import type { EditablePdfLine } from './pdfOcrTypes';
import { loadEditablePdfFont } from './pdfOcrDocument';
import { isBoldStroke, lineTypefaces, strokeProfile, type StrokeProfile } from './ocr/typeface';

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
    const brightness = Float32Array.from({ length: width * height }, (_, index) => (data[index * 4] + data[index * 4 + 1] + data[index * 4 + 2]) / 3);
    const ink = (line.color[0] + line.color[1] + line.color[2]) * 85;
    const isLight = brightness.length > 0 && ink > brightness.reduce((sum, value) => sum + value, 0) / brightness.length;
    return strokeProfile(isLight ? brightness.map((value) => 255 - value) : brightness, width, height);
  });
  const families = lineTypefaces(lines.map((line, index) => ({ profile: profiles[index], weight: Math.min(60, line.text.length), x: line.x, y: line.y, width: line.width, height: line.height })));
  const names = { sans: families.includes('sans') ? await loadFace('sans', false) : '', serif: families.includes('serif') ? await loadFace('serif', false) : '' };
  const ruler = document.createElement('canvas');
  try {
    const paint = ruler.getContext('2d');
    if (!paint) return;
    for (const [index, line] of lines.entries()) {
      const family = families[index];
      paint.font = `100px "${names[family]}"`;
      const { actualBoundingBoxAscent, actualBoundingBoxDescent } = paint.measureText(line.text);
      line.fontFamily = family;
      line.bold = isBoldStroke(profiles[index], line.height * scaleY * 100 / (actualBoundingBoxAscent + actualBoundingBoxDescent));
    }
  } finally { ruler.width = ruler.height = 0; }
}
