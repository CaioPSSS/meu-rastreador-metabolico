import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import {
  searchTacoFoods,
  normalizeSearchText,
  CatalogFoodItem,
} from '@/lib/foodCatalog/search';
import { requireAuthenticatedUser } from '@/lib/serverAuth';
import {
  foodPostSchema,
  getPrismaErrorCode,
  parseJsonBody,
  zodErrorResponse,
} from '@/lib/validation';

export async function GET(request: NextRequest) {
  const auth = await requireAuthenticatedUser(request);
  if (!auth.ok) return auth.response;
  const userId = auth.user.id;

  const { searchParams } = new URL(request.url);
  const query = (searchParams.get('q') || '').slice(0, 120);
  const category = (searchParams.get('category') || '').slice(0, 60).trim() || null;
  const rawLimit = parseInt(searchParams.get('limit') || '120', 10);
  // Clamp estrito de limit (corrige ?limit=-1 e permite carregar todos os 95+ itens TACO)
  const limit = Number.isFinite(rawLimit) ? Math.max(1, Math.min(200, rawLimit)) : 120;

  try {
    const isCustomCategory = category === 'Personalizados';
    const shouldFetchCustom = !category || category === 'Todos' || isCustomCategory;

    let mappedCustom: CatalogFoodItem[] = [];
    if (shouldFetchCustom) {
      // Busca itens customizados do usuário e filtra com normalização de acentos em JS (AUD-P2-11)
      const customFoods = await prisma.foodItem.findMany({
        where: { userId },
        orderBy: { createdAt: 'desc' },
        take: 150,
      });

      const qNorm = normalizeSearchText(query);
      const terms = qNorm ? qNorm.split(/\s+/).filter(Boolean) : [];

      const filteredCustom = terms.length
        ? customFoods.filter((f) => {
            const haystack = normalizeSearchText(`${f.name} ${f.brand ?? ''}`);
            return terms.every((t) => haystack.includes(t));
          })
        : customFoods;

      mappedCustom = filteredCustom.slice(0, Math.min(60, limit)).map((f) => ({
        id: f.id,
        name: f.name,
        brand: f.brand,
        category: 'Personalizados',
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
    }

    // 2. Buscar na base TACO embutida com filtro server-side de categoria (AUD-P1-21)
    const tacoResults = isCustomCategory ? [] : searchTacoFoods(query, limit, category);

    // 3. Mesclar (customizados do usuário primeiro)
    const combined = [...mappedCustom, ...tacoResults].slice(0, limit);

    return NextResponse.json({ foods: combined });
  } catch (err) {
    console.error('[api/foods GET] Erro na busca:', err);
    return NextResponse.json({ error: 'Erro ao buscar alimentos.' }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  const auth = await requireAuthenticatedUser(request);
  if (!auth.ok) return auth.response;
  const userId = auth.user.id;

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
        userId,
        name: data.name,
        brand: data.brand && data.brand.length > 0 ? data.brand : 'Personalizado',
        barcode: cleanBarcode,
        servingSize: data.servingSize,
        servingUnit: data.servingUnit,
        calories: data.calories,
        protein: data.protein,
        carbs: data.carbs,
        fat: data.fat,
        fiber: data.fiber !== undefined ? data.fiber : null,
        sodium: data.sodium !== undefined ? data.sodium : null,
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
