/**
 * Utilitário para compressão e redimensionamento client-side de imagens.
 * - Usa createObjectURL + canvas com fundo branco (evita fundo preto em PNG transparente — AUD-P2-07)
 * - Redimensiona para no máximo 1400px e ajusta qualidade JPEG progressivamente para manter
 *   o payload base64 confortavelmente abaixo do teto de 3.2MB (margem segura sob o limite 4.5MB da Vercel).
 */
export async function compressImageFile(
  file: File,
  maxDimension: number = 1400,
  quality: number = 0.82,
): Promise<string> {
  if (typeof window === 'undefined' || typeof Image === 'undefined') {
    return readAsDataUrl(file);
  }

  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await loadImage(objectUrl);

    let width = img.naturalWidth || img.width;
    let height = img.naturalHeight || img.height;

    if (width > maxDimension || height > maxDimension) {
      if (width > height) {
        height = Math.round((height * maxDimension) / width);
        width = maxDimension;
      } else {
        width = Math.round((width * maxDimension) / height);
        height = maxDimension;
      }
    }

    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, width);
    canvas.height = Math.max(1, height);

    const ctx = canvas.getContext('2d');
    if (!ctx) {
      return readAsDataUrl(file);
    }

    // Preenche fundo branco para evitar transparência virando preto ao converter PNG → JPEG
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);

    let currentQuality = quality;
    let compressed = canvas.toDataURL('image/jpeg', currentQuality);

    // Garante margem segura abaixo do teto da Vercel (<= 2.8M chars base64 ≈ ~2.1MB)
    while (compressed.length > 2_800_000 && currentQuality > 0.45) {
      currentQuality = Math.max(0.45, currentQuality - 0.12);
      compressed = canvas.toDataURL('image/jpeg', currentQuality);
    }

    return compressed;
  } catch {
    // Fallback para leitura direta caso formato (ex.: HEIC sem decodificador nativo) falhe no canvas
    const fallback = await readAsDataUrl(file);
    if (fallback.length > 3_100_000) {
      throw new Error(
        'Imagem muito grande ou formato não suportado pelo navegador (ex.: HEIC). Converta para JPG/PNG ou tire uma nova foto.',
      );
    }
    return fallback;
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = (err) => reject(err);
    img.src = src;
  });
}

function readAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = (event) => {
      const result = event.target?.result;
      if (typeof result === 'string' && result.length > 0) {
        resolve(result);
      } else {
        reject(new Error('Falha ao ler o arquivo de imagem.'));
      }
    };
    reader.onerror = () => reject(new Error('Falha ao ler o arquivo de imagem.'));
    reader.readAsDataURL(file);
  });
}
