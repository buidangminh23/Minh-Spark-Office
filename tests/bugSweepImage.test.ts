import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cropPercentsForView, imageSideForView, type CropSide } from '../src/editors/image/cropMath.ts';
import { imageBaseName } from '../src/editors/image/imageName.ts';

const directions: Record<CropSide, [number, number]> = { top: [0, -1], right: [1, 0], bottom: [0, 1], left: [-1, 0] };

test('a crop side follows the picture through every rotation and flip', () => {
  for (const rotation of [0, 90, 180, 270]) for (const flipX of [false, true]) for (const flipY of [false, true]) {
    for (const side of Object.keys(directions) as CropSide[]) {
      const [x, y] = directions[imageSideForView(side, { rotation, flipX, flipY })];
      const angle = (rotation * Math.PI) / 180;
      const [fx, fy] = [flipX ? -x : x, flipY ? -y : y];
      const shown = [Math.round(fx * Math.cos(angle) - fy * Math.sin(angle)), Math.round(fx * Math.sin(angle) + fy * Math.cos(angle))];
      assert.deepEqual(shown.map((value) => value + 0), directions[side], `${side} ${rotation} ${flipX} ${flipY}`);
    }
  }
});

test('a ratio crop of a quarter turned image has the requested ratio on screen', () => {
  const crop = cropPercentsForView(1600, 1000, '16:9', { rotation: 90, flipX: false, flipY: false });
  const width = 1600 * (1 - (crop.left + crop.right) / 100);
  const height = 1000 * (1 - (crop.top + crop.bottom) / 100);
  assert.ok(Math.abs(height / width - 16 / 9) < 0.02, String(height / width));
  assert.deepEqual(cropPercentsForView(1000, 500, '1:1', { rotation: 0, flipX: true, flipY: false }), { top: 0, bottom: 0, left: 25, right: 25 });
});

test('only a real image extension is removed from the exported name', () => {
  assert.equal(imageBaseName('Mặt bằng tầng 1.2'), 'Mặt bằng tầng 1.2');
  assert.equal(imageBaseName('photo.JPEG'), 'photo');
  assert.equal(imageBaseName('.png'), 'hinh-anh');
});
