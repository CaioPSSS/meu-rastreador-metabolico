import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { fetchOpenFoodFactsByBarcode } from '@/lib/foodCatalog/openFoodFacts';
import { requireAuthenticatedUser } from '@/lib/serverAuth';

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ barcode: string }> },
) {
  // Defesa em profundidade (fecha bypass AUD-P0-07 mesmo em chamadas diretas)
  const auth = await requireAuthenticatedUser(request);
  if (!auth.ok) return auth.response;
  const userId = auth.user.id;

  const { barcode } = await params;
  // Rejeita sufixos não numéricos (ex.: ".png") em vez de sanitizar silenciosamente
  const trimmed = barcode.trim();
  if (!/^\d{6,20}$/.test(trimmed)) {
    return NextResponse.json({ error: 'Código de barras inválido.' }, { status: 400 });
  }

  const cleanBarcode = trimmed;

  try {
    // 1. Verificar se já existe no catálogo do usuário
    const localFood = await prisma.foodItem.findUnique({
      where: { userId_barcode: { userId, barcode: cleanBarcode } },
    });

    if (localFood) {
      return NextResponse.json({ food: localFood, source: 'local' });
    }

    // 2. Buscar no Open Food Facts
    const offFood = await fetchOpenFoodFactsByBarcode(cleanBarcode);

    if (offFood) {
      try {
        const savedFood = await prisma.foodItem.create({
          data: {
            userId,
            name: offFood.name,
            brand: offFood.brand || 'Industrializado',
            barcode: cleanBarcode,
            servingSize: offFood.servingSize,
            servingUnit: offFood.servingUnit,
            calories: offFood.calories,
            protein: offFood.protein,
            carbs: offFood.carbs,
            fat: offFood.fat,
            fiber: offFood.fiber,
            sodium: offFood.sodium,
            isCustom: false,
          },
        });
        return NextResponse.json({ food: savedFood, source: 'openfoodfacts' });
      } catch (insertErr) {
        console.warn('[api/foods/barcode] Falha ao cachear produto OFF no DB:', insertErr);
        return NextResponse.json({ food: offFood, source: 'openfoodfacts' });
      }
    }

    return NextResponse.json(
      { error: 'Produto não encontrado na base de dados.', barcode: cleanBarcode },
      { status: 404 },
    );
  } catch (err) {
    console.error('[api/foods/barcode] Erro:', err);
    return NextResponse.json(
      { error: 'Erro ao consultar código de barras.' },
      { status: 500 },
    );
  }
}
