/**
 * Convención de nombres de fotos de producto (fase 6): `<handle>_<XX>.jpg|jpeg`
 *   - `<handle>`: handle del producto en Medusa (minúsculas, dígitos y guiones).
 *   - `<XX>`: dos dígitos 01–99; define el orden. `_01` es la miniatura.
 * Fotos de un valor de opción (Fase O): `<handle>--<valor>_<XX>.jpg`, con el valor de la opción
 * `metadata.opcion_fotos` del producto en minúsculas, sin tildes y con guiones (`valueSlug`):
 * se asocian a las variantes con ese valor. Van detrás de las generales.
 * Muestras de color (fase 13): `<handle>--<valor>_muestra.png|webp` = la muestra del valor en el
 * selector de la ficha (con transparencia). No van a la galería: se guardan en la metadata del
 * VALOR de la opción (`muestra`), compartida por todos los productos con ese valor.
 * Funciones puras (sin I/O) para poder testearlas.
 */
import path from "node:path";

export interface ParsedImageFile {
  file: string;
  handle: string;
  /** Fase O: slug del valor de opción (`--flores`), o null en las fotos generales. */
  value: string | null;
  position: number;
}

export interface ProductImagePlan {
  handle: string;
  files: ParsedImageFile[];
}

export const IMAGE_FILE_RE =
  /^([a-z0-9]+(?:-[a-z0-9]+)*?)(?:--([a-z0-9]+(?:-[a-z0-9]+)*))?_(\d{2})\.(jpe?g)$/;

/** Valor de opción → parte del nombre de fichero: «Rayas Azules» → `rayas-azules`. */
export const valueSlug = (value: string) =>
  value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");

export const MIME_BY_EXT: Record<string, string> = {
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".webp": "image/webp",
};

/** Muestra de un valor (fase 13): `<handle>--<valor>_muestra.png|webp`. */
export const SWATCH_FILE_RE =
  /^([a-z0-9]+(?:-[a-z0-9]+)*?)--([a-z0-9]+(?:-[a-z0-9]+)*)_muestra\.(png|webp)$/;

/**
 * Muestra del PRODUCTO: `<handle>_muestra.png|webp` (con transparencia). La usa el diseño que pinta
 * una muestra de color propia (la correa a medida, `lib/correa.ts`): si el producto la tiene, el
 * selector enseña la foto; si no, el `color_hex` de su metadata. Se guarda en la metadata del
 * PRODUCTO (`muestra`), no de un valor de opción (las correas no tienen opción de color).
 */
export const PRODUCT_SWATCH_FILE_RE = /^([a-z0-9]+(?:-[a-z0-9]+)*)_muestra\.(png|webp)$/;

/** Muestra del producto, o null si el nombre no lo es (ni es una muestra de valor). */
export function parseProductSwatchFileName(file: string): { file: string; handle: string } | null {
  const base = path.basename(file).toLowerCase();
  if (SWATCH_FILE_RE.test(base)) return null;
  const match = PRODUCT_SWATCH_FILE_RE.exec(base);
  return match ? { file, handle: match[1] as string } : null;
}

export interface ParsedSwatchFile {
  file: string;
  handle: string;
  /** Slug del valor (`valueSlug`). */
  value: string;
}

/** Muestra de color, o null si el nombre no es de muestra. */
export function parseSwatchFileName(file: string): ParsedSwatchFile | null {
  const match = SWATCH_FILE_RE.exec(path.basename(file).toLowerCase());
  return match ? { file, handle: match[1] as string, value: match[2] as string } : null;
}

/** Analiza un nombre de fichero. `null` si no sigue la convención o la posición es 00. */
export function parseImageFileName(file: string): ParsedImageFile | null {
  const match = IMAGE_FILE_RE.exec(path.basename(file).toLowerCase());
  if (!match) return null;
  const position = Number(match[3]);
  if (position < 1) return null;
  return { file, handle: match[1] as string, value: match[2] ?? null, position };
}

/** Orden de las fotos de un producto: generales por posición y después las de cada valor. */
export function imageOrder(
  a: Pick<ParsedImageFile, "value" | "position">,
  b: Pick<ParsedImageFile, "value" | "position">,
): number {
  return (
    Number(a.value !== null) - Number(b.value !== null) ||
    (a.value ?? "").localeCompare(b.value ?? "") ||
    a.position - b.position
  );
}

/**
 * Agrupa ficheros por handle y los ordena: generales por posición y después las de cada valor
 * (alfabético) por posición. Devuelve también los nombres
 * ignorados (no siguen la convención) y los duplicados (misma posición con .jpg y .jpeg).
 */
export function planProductImages(files: string[]): {
  products: ProductImagePlan[];
  ignored: string[];
  duplicates: string[];
} {
  const byHandle = new Map<string, Map<string, ParsedImageFile>>();
  const ignored: string[] = [];
  const duplicates: string[] = [];
  for (const file of files) {
    const parsed = parseImageFileName(file);
    if (!parsed) {
      // Las muestras (fase 13: del valor y del producto) van aparte, no son fotos de la galería
      if (!parseSwatchFileName(file) && !parseProductSwatchFileName(file)) ignored.push(file);
      continue;
    }
    const positions = byHandle.get(parsed.handle) ?? new Map<string, ParsedImageFile>();
    const key = `${parsed.value ?? ""}_${parsed.position}`;
    if (positions.has(key)) {
      duplicates.push(file);
      continue;
    }
    positions.set(key, parsed);
    byHandle.set(parsed.handle, positions);
  }
  const products = [...byHandle.entries()]
    .map(([handle, positions]) => ({
      handle,
      files: [...positions.values()].sort(imageOrder),
    }))
    .sort((a, b) => a.handle.localeCompare(b.handle));
  return { products, ignored, duplicates };
}

/**
 * Nombre original a partir de la URL que genera `file-s3`: `<prefix><nombre>-<ULID><ext>`.
 * Respaldo de `metadata.source_file`, que se pierde si el Admin vuelve a guardar las imágenes
 * del producto (Medusa las recrea sin metadata). Devuelve null si no sigue la convención.
 */
const S3_KEY_RE = /^(.+)-[0-9A-HJKMNP-TV-Z]{26}(\.[a-z0-9]+)$/i;
export function sourceFileFromUrl(url: string): string | null {
  const base = decodeURIComponent(url.split("?")[0]?.split("/").pop() ?? "");
  const m = S3_KEY_RE.exec(base);
  if (!m) return null;
  const file = `${m[1]}${m[2]}`.toLowerCase();
  return parseImageFileName(file) ? file : null;
}

/**
 * Muestras de la carpeta (fase 13), una por valor y producto. Dos ficheros del mismo valor y
 * producto (`.png` y `.webp`) → el segundo, a `duplicates`.
 */
export function planSwatches(files: string[]): {
  swatches: ParsedSwatchFile[];
  duplicates: string[];
} {
  const seen = new Set<string>();
  const swatches: ParsedSwatchFile[] = [];
  const duplicates: string[] = [];
  for (const file of [...files].sort()) {
    const s = parseSwatchFileName(file);
    if (!s) continue;
    const key = `${s.handle}--${s.value}`;
    if (seen.has(key)) duplicates.push(file);
    else {
      seen.add(key);
      swatches.push(s);
    }
  }
  return { swatches, duplicates };
}

export function planProductSwatches(files: string[]): {
  swatches: { file: string; handle: string }[];
  duplicates: string[];
} {
  const seen = new Set<string>();
  const swatches: { file: string; handle: string }[] = [];
  const duplicates: string[] = [];
  for (const file of [...files].sort()) {
    const s = parseProductSwatchFileName(file);
    if (!s) continue;
    if (seen.has(s.handle)) duplicates.push(file);
    else {
      seen.add(s.handle);
      swatches.push(s);
    }
  }
  return { swatches, duplicates };
}

/** Claves de la metadata del VALOR de opción (fase 13). */
export const SWATCH_KEY = "muestra";
/** `<fichero>:<bytes>`: con el mismo, no se vuelve a subir (idempotencia). */
export const SWATCH_SOURCE_KEY = "muestra_fuente";
