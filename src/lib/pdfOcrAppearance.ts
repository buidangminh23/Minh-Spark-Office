import type { EditablePdfLine } from './pdfOcrTypes';
import { loadEditablePdfFont } from './pdfOcrDocument';
import { isBoldStroke, pageTypeface, strokeProfile, type StrokeProfile } from './ocr/typeface';

const faces = new Map<string, Promise<string>>();

function loadFace(family: EditablePdfLine['fontFamily'], bold: boolean): Promise<string> {
  const name = `OfficeOcr-${family}-${bold ? 'bold' : 'regular'}`;
  let face = faces.get(name);
  if (!face) {
    face = loadEditablePdfFont(family, bold).then(async (bytes) => {
      const font = await new FontFace(name, new Uint8Array(bytes).buffer).load();
      document.fonts.add(font);
      return name;
    });
    faces.set(name, face);
  }
  return face;
}

export async function matchOcrAppearance(source: HTMLCanvasElement, lines: EditablePdfLine[], pageWidth: number, pageHeight: number): Promise<void> {
  const context = source.getContext('2d');
  if (!context || !lines.length) return;
  const scaleX = source.width / pageWidth, scaleY = source.height / pageHeight;
  const profiles = lines.map((line): StrokeProfile | null => {
    const width = Math.max(1, Math.round(line.width * scaleX)), height = Math.max(1, Math.round(line.height * scaleY));
    const { data } = context.getImageData(Math.round(line.x * scaleX), Math.round(line.y * scaleY), width, height);
    return strokeProfile(Float32Array.from({ length: width * height }, (_, index) => (data[index * 4] + data[index * 4 + 1] + data[index * 4 + 2]) / 3), width, height);
  });
  const family = pageTypeface(lines.map((line, index) => ({ profile: profiles[index], weight: Math.min(60, line.text.length) })));
  const face = await loadFace(family, false);
  const ruler = document.createElement('canvas');
  try {
    const paint = ruler.getContext('2d');
    if (!paint) return;
    paint.font = `100px "${face}"`;
    for (const [index, line] of lines.entries()) {
      const { actualBoundingBoxAscent, actualBoundingBoxDescent } = paint.measureText(line.text);
      line.fontFamily = family;
      line.bold = isBoldStroke(profiles[index], line.height * scaleY * 100 / (actualBoundingBoxAscent + actualBoundingBoxDescent));
    }
  } finally { ruler.width = ruler.height = 0; }
}
