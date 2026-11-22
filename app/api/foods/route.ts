import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { searchTacoFoods, CatalogFoodItem } from '@/lib/foodCatalog/search';
import { requireApiAuth } from '@/lib/auth';
import {
  foodPostSchema,
  getPrismaErrorCode,
  parseJsonBody,
  zodErrorResponse,
} from '@/lib/validation';

export async function GET(request: NextRequest) {
  const authError = requireApiAuth(request);
  if (authError) return authError;

  const { searchParams } = new URL(request.url);
  const query = (searchParams.get('q') || '').slice(0, 120);
  const rawLimit = parseInt(searchParams.get('limit') || '30', 10);
  // Clamp estrito de limit (corrige ?limit=-1 retornando 94 itens e ?limit=abc retornando [])
  const limit = Number.isFinite(rawLimit) ? Math.max(1, Math.min(200, rawLimit)) : 30;

  try {
    // 1. Buscar alimentos customizados no banco
    const customFoods = await prisma.foodItem.findMany({
      where: query.trim()
        ? {
            OR: [
              { name: { contains: query.trim(), mode: 'insensitive' } },
              { brand: { contains: query.trim(), mode: 'insensitive' } },
            ],
          }
        : undefined,
      orderBy: { createdAt: 'desc' },
      take: Math.min(50, limit),
    });

    const mappedCustom: CatalogFoodItem[] = customFoods.map((f) => ({
      id: f.id,
      name: f.name,
      brand: f.brand,
      barcode: f.barcode,
      servingSize: f.servingSize,
      servingUnit: f.servingUnit,
      calories: f.calories,
      protein: f.protein,
      carbs: f.carbs,
      fat: f.fat,
      fiber: f.fiber,
      sodium: f.sodium,
      isCustom: f.isCustom,
    }));

    // 2. Buscar na base TACO embutida
    const tacoResults = searchTacoFoods(query, limit);

    // 3. Mesclar (customizados do usuário primeiro)
    const combined = [...mappedCustom, ...tacoResults].slice(0, limit);

    return NextResponse.json({ foods: combined });
  } catch (err) {
    console.error('[api/foods GET] Erro na busca:', err);
    return NextResponse.json({ error: 'Erro ao buscar alimentos.' }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  const authError = requireApiAuth(request);
  if (authError) return authError;

  const json = await parseJsonBody(request);
  if (!json.ok) return json.response;

  const parsed = foodPostSchema.safeParse(json.data);
  if (!parsed.success) {
    return zodErrorResponse(parsed.error);
  }

  const data = parsed.data;
  const cleanBarcode = data.barcode ? data.barcode.replace(/\D/g, '') || null : null;

  try {
    const food = await prisma.foodItem.create({
      data: {
        name: data.name,
        brand: data.brand && data.brand.length > 0 ? data.brand : 'Personalizado',
        barcode: cleanBarcode,
        servingSize: data.servingSize,
        servingUnit: data.servingUnit,
        calories: data.calories,
        protein: data.protein,
        carbs: data.carbs,
        fat: data.fat,
        fiber: data.fiber ?? null,
        sodium: data.sodium ?? null,
        isCustom: true,
      },
    });

    return NextResponse.json({ food }, { status: 201 });
  } catch (err: unknown) {
    if (getPrismaErrorCode(err) === 'P2002') {
      return NextResponse.json(
        { error: 'Já existe um alimento cadastrado com este código de barras.' },
        { status: 409 },
      );
    }
    console.error('[api/foods POST] Erro ao cadastrar alimento:', err);
    return NextResponse.json({ error: 'Erro ao cadastrar alimento.' }, { status: 500 });
  }
}
