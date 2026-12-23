const CANVAS_SCALE = 2;
const DEFAULT_SHAPE_SIZE = 300;

export const imageToPng = (src: string, width = 0, height = 0) => new Promise<string>((resolve, reject) => {
  const image = new Image();
  image.onload = () => {
    const w = width || image.naturalWidth || DEFAULT_SHAPE_SIZE;
    const h = height || image.naturalHeight || Math.round((w * (image.naturalHeight || 1)) / (image.naturalWidth || 1));
    const canvas = document.createElement('canvas');
    const vector = src.startsWith('data:image/svg');
    canvas.width = vector ? w * CANVAS_SCALE : image.naturalWidth;
    canvas.height = vector ? h * CANVAS_SCALE : image.naturalHeight;
    const context = canvas.getContext('2d');
    if (!context) return reject(new Error('Không tạo được vùng vẽ.'));
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    resolve(canvas.toDataURL('image/png'));
  };
  image.onerror = () => reject(new Error('Không đọc được ảnh.'));
  image.src = src;
});
