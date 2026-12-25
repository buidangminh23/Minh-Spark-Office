import catalog from './catalog-v1.json';
import type { PresentationData, SlideElement } from '../slideTypes';
import type { SlideContent } from '../storage';
import {
  baseSlide, bestFooterMatch, countAnimations, foldSlide, footerHiddenOnTitle, hasElement, linksToUrl, someElement, starterSlide, tableSize, themeName,
} from './pptHelpers';
import type { MosExamNumber, MosPptProject, MosVersion } from './types';

type PptDeckSeed = {
  slug: string;
  fileName: string;
  title: string;
  titleEn: string;
  scenario: string;
  scenarioEn: string;
  deckHeading: string;
  deckSubtitle: string;
  s2Title: string;
  s2Body: string;
  s3Title: string;
  s3Body: string;
  s4Title: string;
  s4Body: string;
  footerBrand: string;
  speakerNote: string;
  sectionLabel: string;
  portalUrl: string;
  badgeText: string;
  themeTarget: 'sapphire-modern' | 'emerald-executive' | 'sunset-gradient' | 'midnight-dark' | 'minimalist-ivory' | 'coral-vibrant' | 'nordic-steel';
};

export const PPT_SEEDS: PptDeckSeed[] = catalog.seeds.powerpoint as PptDeckSeed[];

function buildStarterDeck(seed: PptDeckSeed, prefix: string): SlideContent {
  const s2 = baseSlide(`${prefix}-s2`, 'title-content', seed.s2Title, seed.s2Body);
  s2.elements.push({
    id: `${prefix}-badge`,
    type: 'shape',
    shapeType: 'rounded-rect',
    x: 66,
    y: 66,
    width: 26,
    height: 15,
    fill: '#2563EB',
    color: '#FFFFFF',
    text: seed.badgeText,
    fontSize: 18,
    fontWeight: 'bold',
    textAlign: 'center',
  });
  const presentation: PresentationData = {
    title: seed.fileName,
    aspectRatio: '16:9',
    themeId: 'office-classic',
    slides: [
      baseSlide(`${prefix}-s1`, 'title', seed.deckHeading, seed.deckSubtitle),
      s2,
      baseSlide(`${prefix}-s3`, 'title-content', seed.s3Title, seed.s3Body),
      baseSlide(`${prefix}-s4`, 'title-content', seed.s4Title, seed.s4Body),
    ],
    sections: [],
    customShows: [],
  };
  return { kind: 'slide', presentation };
}

function isBadge(el: SlideElement, prefix: string, seed: PptDeckSeed): boolean {
  return el.id === `${prefix}-badge` || foldSlide(el.text ?? '') === foldSlide(seed.badgeText);
}

function deckSlides(presentation: PresentationData, prefix: string, seed: PptDeckSeed) {
  return {
    cover: starterSlide(presentation, `${prefix}-s1`, seed.deckHeading),
    second: starterSlide(presentation, `${prefix}-s2`, seed.s2Title),
    third: starterSlide(presentation, `${prefix}-s3`, seed.s3Title),
    appendix: starterSlide(presentation, `${prefix}-s4`, seed.s4Title),
  };
}

function makePptAssocTasks(prefix: string, version: MosVersion, variant: number, seed: PptDeckSeed): MosPptProject['tasks'] {
  const layoutPick = variant % 2 === 0 ? 'comparison' : 'two-content';
  const layoutVi = layoutPick === 'comparison' ? 'So sánh (Comparison)' : 'Hai nội dung (Two Content)';
  const layoutEn = layoutPick === 'comparison' ? 'Comparison' : 'Two Content';
  const theme = themeName(seed.themeTarget);
  const noteLead = /^.{1,18}(?!\S)/u.exec(seed.speakerNote)?.[0].trim() ?? seed.speakerNote.trim();

  const t1: MosPptProject['tasks'][number] = {
    id: `${prefix}-t1`,
    domainId: 'ppt-manage',
    title: `Áp dụng chủ đề thiết kế và thêm trang chiếu ${layoutVi}`,
    titleEn: `Apply presentation theme and insert a ${layoutEn} slide`,
    instruction: `Đổi Chủ đề (Theme) bài thuyết trình sang “${theme}” và chèn thêm 1 trang chiếu mới dùng bố cục ${layoutVi}.`,
    instructionEn: `Apply the “${theme}” Theme and insert a new slide with the ${layoutEn} layout.`,
    ribbonPath: `Thiết kế → Chủ đề · Trang đầu → Trang mới (${layoutVi})`,
    hint: `Vào Thiết kế chọn chủ đề “${theme}”, sau đó ở thẻ Trang đầu bấm Trang mới → chọn bố cục ${layoutVi}.`,
    points: 20,
    solution: {
      steps: [
        `Mở thẻ Thiết kế (Design) trên thanh Ribbon → chọn Chủ đề “${theme}”.`,
        'Quay lại thẻ Trang đầu (Home) → bấm mũi tên cạnh nút Trang mới (New Slide).',
        `Chọn đúng mẫu bố cục ${layoutVi} để thêm trang mới vào bài.`,
      ],
      examTrap: 'Không bấm thẳng vào nửa trên nút New Slide nếu nó tạo ra bố cục Title & Content mặc định thay vì bố cục đề yêu cầu.',
      verifyTip: `Bài thuyết trình mang chủ đề “${theme}” và có tối thiểu 5 trang chiếu chứa bố cục ${layoutEn}.`,
    },
    applySampleSolution: (sc) => {
      sc.presentation.themeId = seed.themeTarget;
      sc.presentation.slides.push({
        id: `${prefix}-added`,
        layout: layoutPick,
        background: { type: 'solid', value: '#FFFFFF' },
        elements: [],
        notes: '',
        transition: { type: 'none', duration: 0.5 },
      });
    },
    check: (sc) => {
      const themeOk = sc.presentation.themeId === seed.themeTarget;
      const layoutOk = sc.presentation.slides.length >= 5 && sc.presentation.slides.some((s) => s.layout === layoutPick);
      return themeOk && layoutOk
        ? { passed: true, detail: `Đã áp dụng chủ đề “${theme}” và chèn trang ${layoutVi}.` }
        : { passed: false, detail: `Chủ đề “${theme}”: ${themeOk ? 'đạt' : 'chưa đạt'}. Trang mới bố cục ${layoutVi}: ${layoutOk ? 'đạt' : 'chưa đạt'}.` };
    },
  };

  const visualMode = variant % 3;
  const t2: MosPptProject['tasks'][number] = visualMode === 0
    ? {
        id: `${prefix}-t2`,
        domainId: 'ppt-content',
        title: 'Chèn Bảng dữ liệu (Table) vào Slide 3',
        titleEn: 'Insert a comparison Table on Slide 3',
        instruction: `Trên trang chiếu số 3 (“${seed.s3Title}”), chèn một đối tượng Bảng (Table) tối thiểu 3 cột × 3 dòng.`,
        instructionEn: `On Slide 3 (“${seed.s3Title}”), insert a Table with at least 3 columns and 3 rows.`,
        ribbonPath: 'Chọn Slide 3 → Chèn (Insert) → Bảng (Table)',
        hint: 'Chọn Slide 3 ở cột trái, mở thẻ Chèn → Bảng và chèn một bảng dữ liệu vào trang chiếu.',
        points: 20,
        solution: {
          steps: [
            `Bấm chọn Slide 3 (“${seed.s3Title}”) ở danh sách thu nhỏ bên trái.`,
            'Mở thẻ Chèn (Insert) trên thanh công cụ.',
            'Bấm Bảng (Table) và chọn kích thước từ 3×3 trở lên để đưa bảng vào trang chiếu.',
          ],
          examTrap: 'Chú ý chọn đúng trang nội dung trước khi bấm Chèn bảng để tránh đặt nhầm lên trang bìa.',
          verifyTip: 'Trên trang chiếu xuất hiện khung bảng có lưới ô dữ liệu rõ ràng.',
        },
        applySampleSolution: (sc) => {
          sc.presentation.slides[2]?.elements.push({
            id: `${prefix}-tbl`,
            type: 'table',
            x: 10,
            y: 28,
            width: 80,
            height: 48,
            tableRows: 3,
            tableCols: 3,
          });
        },
        check: (sc) =>
          hasElement(deckSlides(sc.presentation, prefix, seed).third, 'table', (el) => tableSize(el).rows >= 3 && tableSize(el).cols >= 3)
            ? { passed: true, detail: `Trang “${seed.s3Title}” đã có Bảng từ 3 cột × 3 dòng.` }
            : { passed: false, detail: `Trang “${seed.s3Title}” chưa có Bảng tối thiểu 3 cột × 3 dòng.` },
      }
    : visualMode === 1
      ? {
          id: `${prefix}-t2`,
          domainId: 'ppt-content',
          title: 'Chèn Biểu đồ trực quan (Chart) vào Slide 3',
          titleEn: 'Insert a data Chart on Slide 3',
          instruction: `Trên trang chiếu số 3 (“${seed.s3Title}”), chèn một Biểu đồ (Chart) để minh hoạ xu hướng số liệu.`,
          instructionEn: `On Slide 3 (“${seed.s3Title}”), insert a Chart to visualize the data trend.`,
          ribbonPath: 'Chọn Slide 3 → Chèn (Insert) → Biểu đồ (Chart)',
          hint: 'Chuyển tới Slide 3, mở thẻ Chèn → bấm Biểu đồ (Chart) và chọn kiểu biểu đồ cột, đường hoặc tròn.',
          points: 20,
          solution: {
            steps: [
              `Chọn trang chiếu số 3 (“${seed.s3Title}”) trong ngăn danh sách trang.`,
              'Mở thẻ Chèn (Insert) → bấm nút Biểu đồ (Chart).',
              'Chọn kiểu biểu đồ phù hợp (Column / Line / Doughnut) và bấm Chèn.',
            ],
            examTrap: 'Không vẽ các hình chữ nhật rời bằng Shape để giả làm biểu đồ cột.',
            verifyTip: 'Đối tượng Biểu đồ dữ liệu chuẩn xuất hiện trực tiếp trên Slide 3.',
          },
          applySampleSolution: (sc) => {
            sc.presentation.slides[2]?.elements.push({
              id: `${prefix}-chart`,
              type: 'chart',
              x: 10,
              y: 26,
              width: 78,
              height: 52,
              chartType: version === '2016' ? 'column' : 'doughnut',
            });
          },
          check: (sc) =>
            hasElement(deckSlides(sc.presentation, prefix, seed).third, 'chart')
              ? { passed: true, detail: `Trang “${seed.s3Title}” đã có Biểu đồ.` }
              : { passed: false, detail: `Trang “${seed.s3Title}” chưa có Biểu đồ (Chart).` },
        }
      : {
          id: `${prefix}-t2`,
          domainId: 'ppt-content',
          title: 'Chèn sơ đồ quy trình SmartArt và gắn Siêu liên kết',
          titleEn: 'Insert a SmartArt graphic and add a Hyperlink',
          instruction: `Chèn một sơ đồ SmartArt vào Slide 3 (“${seed.s3Title}”) và gắn siêu liên kết “${seed.portalUrl}” lên một đối tượng chữ hoặc thẻ hình trong bài.`,
          instructionEn: `Insert a SmartArt graphic on Slide 3 (“${seed.s3Title}”) and attach the hyperlink “${seed.portalUrl}” to any text or shape object.`,
          copyTokens: [seed.portalUrl],
          ribbonPath: 'Chèn → SmartArt · Chèn → Liên kết (Ctrl + K)',
          hint: `Chèn 1 sơ đồ SmartArt trên Slide 3, sau đó chọn thẻ nhãn trên Slide 2 bấm Chèn → Liên kết nhập “${seed.portalUrl}”.`,
          points: 20,
          solution: {
            steps: [
              'Chọn Slide 3, vào thẻ Chèn (Insert) → bấm SmartArt → chọn mẫu Quy trình (Process) rồi chèn.',
              'Chọn một khung tiêu đề hoặc hình khối trên trang chiếu.',
              `Mở Chèn → Liên kết (hoặc Ctrl + K), dán địa chỉ “${seed.portalUrl}” rồi bấm OK.`,
            ],
            formulaOrValue: seed.portalUrl,
            shortcut: 'Ctrl + K',
            examTrap: 'Hoàn thành đủ cả 2 phần: sơ đồ SmartArt và liên kết điều hướng URL.',
            verifyTip: 'Slide 3 có sơ đồ SmartArt và bài thuyết trình có đối tượng gắn liên kết hoạt động.',
          },
          applySampleSolution: (sc) => {
            sc.presentation.slides[2]?.elements.push({
              id: `${prefix}-sa`,
              type: 'smartart',
              x: 10,
              y: 28,
              width: 78,
              height: 48,
              smartArtType: 'process',
            });
            if (sc.presentation.slides[0]?.elements[0]) {
              sc.presentation.slides[0].elements[0].link = { kind: 'url', url: seed.portalUrl };
            }
          },
          check: (sc) => {
            const hasSa = hasElement(deckSlides(sc.presentation, prefix, seed).third, 'smartart');
            const linkOk = someElement(sc.presentation.slides, (el) => linksToUrl(el, seed.portalUrl));
            return hasSa && linkOk
              ? { passed: true, detail: 'Đã chèn sơ đồ SmartArt và gắn siêu liên kết thành công.' }
              : { passed: false, detail: `SmartArt trên trang “${seed.s3Title}”: ${hasSa ? 'đạt' : 'chưa đạt'}. Liên kết tới “${seed.portalUrl}”: ${linkOk ? 'đạt' : 'chưa đạt'}.` };
          },
        };

  const t3: MosPptProject['tasks'][number] = version === '2016'
    ? {
        id: `${prefix}-t3`,
        domainId: 'ppt-motion',
        title: 'Chuyển cảnh Fade/Wipe toàn bài và gắn Hoạt hình trên Slide 2',
        titleEn: 'Apply Fade/Wipe transition to all slides and animate Slide 2',
        instruction: `Áp dụng hiệu ứng chuyển tiếp Mờ dần (Fade) hoặc Lau (Wipe) cho tất cả trang chiếu và gắn ít nhất 1 hiệu ứng Hoạt hình (Animation) cho đối tượng trên Slide 2 (“${seed.s2Title}”).`,
        instructionEn: `Apply the Fade or Wipe transition to all slides and add an Animation effect to at least one object on Slide 2 (“${seed.s2Title}”).`,
        ribbonPath: 'Chuyển tiếp → Mờ dần / Lau → Áp dụng tất cả · Hoạt hình (Slide 2)',
        hint: 'Trong thẻ Chuyển tiếp chọn Mờ dần (Fade) hoặc Lau (Wipe) rồi bấm Áp dụng tất cả; tiếp theo chọn đối tượng trên Slide 2 và gắn 1 hiệu ứng trong thẻ Hoạt hình.',
        points: 20,
        solution: {
          steps: [
            'Mở thẻ Chuyển tiếp (Transitions) → chọn hiệu ứng Mờ dần (Fade) hoặc Lau (Wipe).',
            'Bấm nút Áp dụng tất cả (Apply To All) để đồng bộ mọi trang chiếu.',
            'Chuyển sang Slide 2, chọn khung nội dung hoặc nhãn hình và bấm chọn 1 hiệu ứng trong thẻ Hoạt hình (Animations).',
          ],
          examTrap: 'Nếu quên bấm Apply To All, trang chiếu mới thêm sẽ vẫn ở trạng thái None và mất điểm.',
          verifyTip: 'Tất cả slide đều có chuyển cảnh Fade/Wipe và Slide 2 có huy hiệu số hoạt hình.',
        },
        applySampleSolution: (sc) => {
          for (const slide of sc.presentation.slides) {
            slide.transition = { ...slide.transition, type: 'fade', duration: 1 };
          }
          if (sc.presentation.slides[1]?.elements[0]) {
            sc.presentation.slides[1].elements[0].animation = { type: 'fade-in', duration: 0.6, delay: 0 };
          }
        },
        check: (sc) => {
          const allTrans = sc.presentation.slides.length > 0 && sc.presentation.slides.every((s) => s.transition.type === 'fade' || s.transition.type === 'wipe');
          const animOk = countAnimations(deckSlides(sc.presentation, prefix, seed).second?.elements ?? []) >= 1;
          return allTrans && animOk
            ? { passed: true, detail: 'Toàn bộ slide đã có chuyển cảnh và Slide 2 đã gắn hoạt hình.' }
            : { passed: false, detail: 'Cần áp dụng chuyển cảnh Fade/Wipe cho TẤT CẢ slide và gắn hoạt hình trên Slide 2.' };
        },
      }
    : {
        id: `${prefix}-t3`,
        domainId: 'ppt-motion',
        title: 'Áp dụng chuyển cảnh Biến đổi (Morph) và hoạt hình đối tượng Slide 2',
        titleEn: 'Apply Morph transition across slides and animate Slide 2',
        instruction: `Áp dụng hiệu ứng chuyển tiếp Biến đổi (Morph) cho toàn bộ các trang chiếu và gắn ít nhất 1 hiệu ứng Hoạt hình cho đối tượng trên Slide 2 (“${seed.s2Title}”).`,
        instructionEn: `Apply the Morph transition to all slides and attach an Animation to an object on Slide 2 (“${seed.s2Title}”).`,
        ribbonPath: `Chuyển tiếp → Biến đổi (Morph) → Áp dụng tất cả (${version === '2019' ? 'MO-300' : 'MO-310'})`,
        hint: 'Vào thẻ Chuyển tiếp chọn Biến đổi (Morph) → bấm Áp dụng tất cả, sau đó sang Slide 2 gắn 1 hiệu ứng Hoạt hình.',
        points: 20,
        solution: {
          steps: [
            'Mở thẻ Chuyển tiếp (Transitions) → chọn hiệu ứng Biến đổi (Morph).',
            'Bấm Áp dụng tất cả (Apply To All) để toàn bộ bộ slide chuyển động mượt mà.',
            'Chọn Slide 2, bấm vào thẻ hình hoặc khung chữ rồi chọn 1 hiệu ứng trong thẻ Hoạt hình.',
          ],
          examTrap: 'Morph là hiệu ứng trọng tâm từ kỳ thi MOS 2019 và MOS 365; nhớ bấm Apply To All sau khi thêm slide mới.',
          verifyTip: 'Mọi trang chiếu đều mang chuyển tiếp Morph và đối tượng trên Slide 2 có gắn hoạt hình.',
        },
        applySampleSolution: (sc) => {
          for (const slide of sc.presentation.slides) {
            slide.transition = { ...slide.transition, type: 'morph', duration: 1 };
          }
          if (sc.presentation.slides[1]?.elements[0]) {
            sc.presentation.slides[1].elements[0].animation = { type: 'fly-in', duration: 0.6, delay: 0 };
          }
        },
        check: (sc) => {
          const morphOk = sc.presentation.slides.length > 0 && sc.presentation.slides.every((s) => s.transition.type === 'morph');
          const animOk = countAnimations(deckSlides(sc.presentation, prefix, seed).second?.elements ?? []) >= 1;
          return morphOk && animOk
            ? { passed: true, detail: 'Đã áp dụng chuyển tiếp Morph toàn bài và hoạt hình trên Slide 2.' }
            : { passed: false, detail: 'Cần đặt chuyển tiếp Morph cho tất cả các trang và gắn ít nhất 1 hoạt hình ở Slide 2.' };
        },
      };

  const t4: MosPptProject['tasks'][number] = {
    id: `${prefix}-t4`,
    domainId: 'ppt-manage',
    title: 'Ẩn trang phụ lục nội bộ và bổ sung Ghi chú diễn giả (Speaker Notes)',
    titleEn: 'Hide the internal appendix slide and add Speaker Notes',
    instruction: `Đặt chế độ Ẩn trang chiếu (Hide Slide) cho trang phụ lục “${seed.s4Title}” và nhập ghi chú thuyết trình chứa cụm “${noteLead}” vào Slide 1.`,
    instructionEn: `Hide the appendix slide “${seed.s4Title}” and add speaker notes containing “${noteLead}” on Slide 1.`,
    copyTokens: [seed.speakerNote],
    ribbonPath: 'Chuột phải / Trình chiếu → Ẩn slide · Khung Ghi chú (Notes) Slide 1',
    hint: `Chọn trang “${seed.s4Title}” bật Ẩn trang chiếu, sau đó về Slide 1 dán nội dung ghi chú diễn giả vào khung Notes bên dưới.`,
    points: 20,
    solution: {
      steps: [
        `Chọn trang phụ lục “${seed.s4Title}” ở cột trái → bật Ẩn slide (Hide Slide) trong thẻ Trình chiếu hoặc menu chuột phải.`,
        'Chuyển về Slide 1 (trang tiêu đề mở đầu).',
        'Mở khung Ghi chú (Notes) phía dưới trang chiếu và dán nội dung ghi chú bằng nút Click-to-Copy.',
      ],
      formulaOrValue: seed.speakerNote,
      examTrap: 'Đề yêu cầu Ẩn (Hide Slide) chứ KHÔNG xoá trang phụ lục — xoá mất trang sẽ bị trừ điểm.',
      verifyTip: 'Trang phụ lục có biểu tượng gạch chéo ẩn và Slide 1 lưu đầy đủ lời dẫn diễn giả.',
    },
    applySampleSolution: (sc) => {
      const target = sc.presentation.slides.find((s) => foldSlide(s.elements[0]?.text ?? '').includes(foldSlide(seed.s4Title))) ?? sc.presentation.slides[3];
      if (target) target.hidden = true;
      if (sc.presentation.slides[0]) sc.presentation.slides[0].notes = seed.speakerNote;
    },
    check: (sc) => {
      const { cover, appendix } = deckSlides(sc.presentation, prefix, seed);
      const hiddenOk = Boolean(appendix?.hidden);
      const noteOk = foldSlide(cover?.notes ?? '').includes(foldSlide(noteLead));
      return hiddenOk && noteOk
        ? { passed: true, detail: 'Đã ẩn trang phụ lục nội bộ và điền ghi chú diễn giả trên Slide 1.' }
        : { passed: false, detail: `Ẩn trang “${seed.s4Title}”: ${hiddenOk ? 'đạt' : 'chưa đạt'}. Ghi chú diễn giả ở Slide 1: ${noteOk ? 'đạt' : 'chưa đạt'}.` };
    },
  };

  const t5: MosPptProject['tasks'][number] = version === '365'
    ? {
        id: `${prefix}-t5`,
        domainId: 'ppt-deliver',
        title: `Bật Chân trang “${seed.footerBrand}”, Số trang và thêm Nhận xét rà soát`,
        titleEn: `Set Footer “${seed.footerBrand}”, Slide Numbers & add a Review Comment`,
        instruction: `Bật hiển thị Số trang chiếu, đặt Chân trang (Footer) chứa “${seed.footerBrand}” và đính kèm ít nhất 1 Nhận xét (Comment) rà soát trên Slide 1.`,
        instructionEn: `Enable Slide Numbers, set Footer text to “${seed.footerBrand}”, and attach a Review Comment on Slide 1.`,
        copyTokens: [seed.footerBrand],
        ribbonPath: 'Chèn → Đầu & chân trang · Xem lại → Nhận xét mới',
        hint: `Mở Đầu & chân trang bật Số trang + nhập “${seed.footerBrand}”, sau đó sang thẻ Xem lại thêm 1 Nhận xét trên Slide 1.`,
        points: 20,
        solution: {
          steps: [
            `Mở Chèn → Đầu & chân trang, tích bật Số trang chiếu và nhập “${seed.footerBrand}” vào ô Chân trang.`,
            'Bấm Áp dụng cho tất cả để lưu cấu hình chân trang.',
            'Trên Slide 1, mở thẻ Xem lại (Review) → bấm Nhận xét mới (New Comment), nhập ý kiến kiểm duyệt rồi bấm Đăng.',
          ],
          formulaOrValue: seed.footerBrand,
          examTrap: 'Kiểm tra đủ cả 3 điều kiện: Số trang bật, Chân trang đúng chuỗi và có ít nhất 1 Comment.',
          verifyTip: `Chân trang hiện “${seed.footerBrand}” kèm số trang và Slide 1 có gắn nhận xét.`,
        },
        applySampleSolution: (sc) => {
          sc.presentation.headerFooter = { showSlideNumber: true, showFooter: true, footerText: seed.footerBrand };
          if (sc.presentation.slides[0]) {
            sc.presentation.slides[0].comments = [{ id: `${prefix}-cm`, author: 'Reviewer', text: 'Đã duyệt bố cục 365', createdAt: 1 }];
          }
        },
        check: (sc) => {
          const { footerText: ftr, footerOk: ftrOk, numberOk: numOk } = bestFooterMatch(sc.presentation, seed.footerBrand);
          const cmtOk = (deckSlides(sc.presentation, prefix, seed).cover?.comments?.length ?? 0) >= 1;
          return numOk && ftrOk && cmtOk
            ? { passed: true, detail: `Đã bật chân trang “${ftr}”, số trang và nhận xét kiểm duyệt.` }
            : { passed: false, detail: `Cần bật Số trang, Chân trang “${seed.footerBrand}” và ít nhất 1 Nhận xét trên Slide 1.` };
        },
      }
    : {
        id: `${prefix}-t5`,
        domainId: 'ppt-deliver',
        title: `Bật Chân trang “${seed.footerBrand}”, Số trang và phân nhóm Phần (Section)`,
        titleEn: `Enable Footer “${seed.footerBrand}”, Slide Numbers & add a Section`,
        instruction: `Bật Số trang chiếu, nhập Chân trang chứa “${seed.footerBrand}” (ẩn trên trang tiêu đề) và tạo ít nhất 1 Phần (Section), ví dụ “${seed.sectionLabel}”.`,
        instructionEn: `Enable Slide Numbers, set Footer to “${seed.footerBrand}” (hidden on title slide), and add a Section.`,
        copyTokens: [seed.footerBrand, seed.sectionLabel],
        ribbonPath: 'Chèn → Đầu & chân trang · Trang đầu → Phần (Section)',
        hint: `Thiết lập Chân trang “${seed.footerBrand}” + Số trang, sau đó ở thẻ Trang đầu bấm Phần → Thêm phần.`,
        points: 20,
        solution: {
          steps: [
            `Mở hộp thoại Đầu & chân trang, bật Số trang chiếu và nhập “${seed.footerBrand}” vào Chân trang.`,
            'Tích chọn Không hiện trên trang tiêu đề (Don’t show on title slide) rồi áp dụng.',
            `Ở thẻ Trang đầu (Home) → bấm Phần (Section) → Thêm phần và đặt tên “${seed.sectionLabel}”.`,
          ],
          formulaOrValue: seed.footerBrand,
          examTrap: 'Đừng bỏ sót thao tác chia Phần (Section) để tổ chức cấu trúc bài thuyết trình.',
          verifyTip: `Chân trang lưu “${seed.footerBrand}”, số trang bật và danh sách slide được gom theo Phần.`,
        },
        applySampleSolution: (sc) => {
          sc.presentation.headerFooter = { showSlideNumber: true, showFooter: true, footerText: seed.footerBrand, hideOnTitle: true };
          sc.presentation.sections = [{ id: `${prefix}-sec`, name: seed.sectionLabel }];
        },
        check: (sc) => {
          const { footerText: ftr, footerOk: ftrOk, numberOk: numOk } = bestFooterMatch(sc.presentation, seed.footerBrand);
          const secOk = (sc.presentation.sections?.length ?? 0) >= 1;
          const hideOk = footerHiddenOnTitle(sc.presentation, deckSlides(sc.presentation, prefix, seed).cover);
          return numOk && ftrOk && secOk && hideOk
            ? { passed: true, detail: `Đã thiết lập chân trang “${ftr}”, số trang và phân nhóm Section.` }
            : { passed: false, detail: `Cần bật Số trang, Chân trang “${seed.footerBrand}” (${hideOk ? 'đã ẩn' : 'chưa ẩn'} trên trang tiêu đề) và tạo ít nhất 1 Section.` };
        },
      };

  return [t1, t2, t3, t4, t5];
}

function makeInvestorBriefingTask(prefix: string, seed: PptDeckSeed): MosPptProject['tasks'][number] {
  return {
    id: `${prefix}-t2`,
    domainId: 'ppt-content',
    title: 'Minh hoạ quy trình và xu hướng cho nhà đầu tư',
    titleEn: 'Illustrate the process and trend for investors',
    instruction: `Chèn SmartArt Quy trình trên Slide 2 (“${seed.s2Title}”). Trên Slide 3 (“${seed.s3Title}”), chèn biểu đồ Đường và thêm câu sau vào ghi chú diễn giả: “${seed.speakerNote}”`,
    instructionEn: `Insert a Process SmartArt on Slide 2 (“${seed.s2Title}”). On Slide 3 (“${seed.s3Title}”), insert a Line chart and add the following sentence to the speaker notes: “${seed.speakerNote}”`,
    copyTokens: [seed.speakerNote],
    ribbonPath: 'Chèn → SmartArt / Biểu đồ · Ghi chú',
    hint: 'Chọn Slide 2 để minh hoạ quy trình, sau đó chọn Slide 3 để chuẩn bị phần trình bày số liệu.',
    points: 20,
    solution: {
      steps: [
        'Chọn Slide 2, vào thẻ Chèn, nhóm SmartArt và bấm Quy trình.',
        'Chọn Slide 3, mở Chèn → Biểu đồ rồi chọn loại Đường.',
        `Mở ngăn Ghi chú của Slide 3 và nhập “${seed.speakerNote}”.`,
      ],
      verifyTip: 'Slide 2 có sơ đồ quy trình. Slide 3 có biểu đồ đường và ghi chú cho người trình bày.',
    },
    applySampleSolution: ({ presentation }) => {
      const [, processSlide, trendSlide] = presentation.slides;
      processSlide.elements.push({
        id: `${prefix}-process`, type: 'smartart', smartArtType: 'process',
        x: 8, y: 32, width: 80, height: 48,
        smartArtItems: [
          { title: 'Chuẩn bị', desc: 'Xác định nguồn lực' },
          { title: 'Triển khai', desc: 'Thực hiện kế hoạch' },
          { title: 'Đánh giá', desc: 'Đo lường kết quả' },
        ],
      });
      trendSlide.elements.push({
        id: `${prefix}-trend`, type: 'chart', chartType: 'line',
        x: 10, y: 36, width: 74, height: 46,
        chartCategories: ['Q1', 'Q2', 'Q3'], chartSeries: [{ name: 'Kết quả', values: [12, 18, 26], color: '#0284C7' }],
      });
      trendSlide.notes = seed.speakerNote;
    },
    check: ({ presentation }) => {
      const { second, third } = deckSlides(presentation, prefix, seed);
      const process = hasElement(second, 'smartart', (el) => el.smartArtType === 'process');
      const line = hasElement(third, 'chart', (el) => el.chartType === 'line');
      return process && line && foldSlide(third?.notes ?? '').includes(foldSlide(seed.speakerNote))
        ? { passed: true, detail: 'Đã có sơ đồ quy trình, biểu đồ đường và ghi chú đúng trang chiếu.' }
        : { passed: false, detail: 'Kiểm tra SmartArt Quy trình trên Slide 2, biểu đồ Đường và nội dung ghi chú trên Slide 3.' };
    },
  };
}

function makeReviewEvidenceTask(prefix: string, seed: PptDeckSeed): MosPptProject['tasks'][number] {
  return {
    id: `${prefix}-t2`,
    domainId: 'ppt-content',
    title: 'Lập bảng đối chiếu và liên kết nguồn minh chứng',
    titleEn: 'Prepare an evidence table and link its source',
    instruction: `Trên Slide 2 (“${seed.s2Title}”), gắn liên kết “${seed.portalUrl}” cho hình “${seed.badgeText}”. Chèn bảng 4 hàng × 3 cột trên Slide 4 (“${seed.s4Title}”) rồi thêm ghi chú diễn giả “${seed.sectionLabel}” trên chính slide này.`,
    instructionEn: `Link the “${seed.badgeText}” shape on Slide 2 (“${seed.s2Title}”) to “${seed.portalUrl}”. On Slide 4 (“${seed.s4Title}”), insert a 4-row, 3-column table and add “${seed.sectionLabel}” to that slide's speaker notes.`,
    copyTokens: [seed.portalUrl, seed.sectionLabel],
    ribbonPath: 'Chèn → Liên kết / Bảng · Ghi chú',
    hint: 'Chọn hình có nhãn trên Slide 2 trước khi mở Liên kết. Bảng đối chiếu và ghi chú thuộc trang phụ lục.',
    points: 20,
    solution: {
      steps: [
        `Trên Slide 2, chọn hình “${seed.badgeText}”, bấm Ctrl + K và gắn liên kết đến “${seed.portalUrl}”.`,
        'Chọn Slide 4. Trong thẻ Chèn, mở Bảng và chọn 3 cột, 4 hàng.',
        `Trong ngăn Ghi chú của Slide 4, nhập “${seed.sectionLabel}”.`,
      ],
      verifyTip: 'Kiểm tra liên kết của hình, kích thước bảng phụ lục và ghi chú ở Slide 4.',
    },
    applySampleSolution: ({ presentation }) => {
      const badge = presentation.slides[1].elements.find((el) => el.id === `${prefix}-badge`);
      if (badge) badge.link = { kind: 'url', url: seed.portalUrl };
      const appendix = presentation.slides[3];
      appendix.elements.push({
        id: `${prefix}-evidence`, type: 'table', x: 8, y: 36, width: 80, height: 48,
        tableRows: 4, tableCols: 3, tableData: Array.from({ length: 4 }, () => ['', '', '']),
      });
      appendix.notes = seed.sectionLabel;
    },
    check: ({ presentation }) => {
      const { second, appendix } = deckSlides(presentation, prefix, seed);
      const linked = hasElement(second, 'shape', (el) => isBadge(el, prefix, seed) && linksToUrl(el, seed.portalUrl));
      const table = hasElement(appendix, 'table', (el) => tableSize(el).rows === 4 && tableSize(el).cols === 3);
      return linked && table && foldSlide(appendix?.notes ?? '').includes(foldSlide(seed.sectionLabel))
        ? { passed: true, detail: 'Liên kết nguồn, bảng đối chiếu và ghi chú phụ lục đã đúng.' }
        : { passed: false, detail: 'Kiểm tra URL trên hình ở Slide 2, bảng 4 hàng × 3 cột và ghi chú trên Slide 4.' };
    },
  };
}

function makePptExpertTasks(prefix: string, version: MosVersion, examNumber: MosExamNumber, orderIdx: number, seed: PptDeckSeed): MosPptProject['tasks'] {
  const theme = themeName(seed.themeTarget);
  const t1: MosPptProject['tasks'][number] = {
    id: `${prefix}-t1`,
    domainId: 'ppt-deliver',
    title: `Chuẩn hoá Bố cục gốc (Slide Master) với chân trang “${seed.footerBrand}” và chủ đề mới`,
    titleEn: `Configure Slide Master footer “${seed.footerBrand}” & presentation theme`,
    instruction: `Đổi Chủ đề bài thuyết trình sang “${theme}”, mở Bố cục gốc (Slide Master) bật kích hoạt, điền chân trang “${seed.footerBrand}” và bật Số trang chiếu.`,
    instructionEn: `Apply theme “${theme}”, enable Slide Master with footer “${seed.footerBrand}”, and turn on Slide Numbers.`,
    copyTokens: [seed.footerBrand],
    ribbonPath: 'Thiết kế → Chủ đề · Xem (View) → Bố cục gốc (Slide Master)',
    hint: `Chọn chủ đề “${theme}”, sau đó mở Xem → Bố cục gốc (Slide Master), bật áp dụng, điền “${seed.footerBrand}” và bật Số trang.`,
    points: 20,
    solution: {
      steps: [
        `Mở thẻ Thiết kế (Design) → chọn chủ đề “${theme}”.`,
        'Chuyển sang thẻ Xem (View) → bấm mở hộp cấu hình Bố cục gốc (Slide Master).',
        `Bật kích hoạt Bố cục gốc (Slide Master), dán “${seed.footerBrand}” vào Chân trang và bật Số trang rồi bấm Lưu thiết lập Master.`,
      ],
      formulaOrValue: seed.footerBrand,
      examTrap: 'Đề Expert kiểm tra trực tiếp cấu hình trong Bố cục gốc (Slide Master) chứ không chỉ hộp thoại Header & Footer thường.',
      verifyTip: `Chủ đề đổi sang ${theme} và Bố cục gốc (Slide Master) đang bật với chân trang “${seed.footerBrand}”.`,
    },
    applySampleSolution: (sc) => {
      sc.presentation.themeId = seed.themeTarget;
      sc.presentation.slideMaster = { enabled: true, showSlideNumber: true, footerText: seed.footerBrand };
    },
    check: (sc) => {
      const themeOk = sc.presentation.themeId === seed.themeTarget;
      const sm = sc.presentation.slideMaster;
      const smOk = Boolean(sm?.enabled && sm?.showSlideNumber && foldSlide(sm?.footerText ?? '').includes(foldSlide(seed.footerBrand)));
      return themeOk && smOk
        ? { passed: true, detail: `Đã đồng bộ chủ đề và Bố cục gốc (Slide Master) “${sm?.footerText}”.` }
        : { passed: false, detail: `Cần đổi Chủ đề sang “${theme}” và cấu hình Bố cục gốc (Slide Master) bật Số trang + Chân trang “${seed.footerBrand}”.` };
    },
  };

  const t2: MosPptProject['tasks'][number] = {
    id: `${prefix}-t2`,
    domainId: 'ppt-content',
    title: 'Kết hợp Biểu đồ số liệu, Bảng quy cách và liên kết điều hướng',
    titleEn: 'Insert Chart, Table, and external navigation Hyperlink',
    instruction: `Chèn 1 Biểu đồ (Chart) và 1 Bảng (Table) vào các trang nội dung (không đặt trên trang tiêu đề), đồng thời gắn siêu liên kết “${seed.portalUrl}” lên thẻ hình “${seed.badgeText}” trên Slide 2 (“${seed.s2Title}”).`,
    instructionEn: `Insert both a Chart and a Table on content slides (not the title slide), and attach hyperlink “${seed.portalUrl}” to the “${seed.badgeText}” shape on Slide 2 (“${seed.s2Title}”).`,
    copyTokens: [seed.portalUrl],
    ribbonPath: 'Chèn → Biểu đồ · Chèn → Bảng · Chèn → Liên kết',
    hint: `Chèn Biểu đồ và Bảng trên Slide 3, sau đó chọn nhãn hình trên Slide 2 gắn liên kết “${seed.portalUrl}”.`,
    points: 20,
    solution: {
      steps: [
        'Trên Slide 3, vào thẻ Chèn → chèn 1 Biểu đồ (Chart) và 1 Bảng dữ liệu (Table).',
        `Chuyển sang Slide 2, bấm chọn thẻ hình “${seed.badgeText}”.`,
        `Nhấn Ctrl + K (Chèn → Liên kết), dán URL “${seed.portalUrl}” và bấm Áp dụng.`,
      ],
      formulaOrValue: seed.portalUrl,
      shortcut: 'Ctrl + K',
      examTrap: 'Đảm bảo có đủ cả 3 đối tượng: Chart, Table và Hyperlink trên đối tượng trang chiếu.',
      verifyTip: 'Bài thuyết trình có đủ Biểu đồ, Bảng và siêu liên kết hoạt động.',
    },
    applySampleSolution: (sc) => {
      sc.presentation.slides[2]?.elements.push(
        { id: `${prefix}-ch`, type: 'chart', x: 8, y: 26, width: 40, height: 50, chartType: 'column' },
        { id: `${prefix}-tb`, type: 'table', x: 52, y: 26, width: 40, height: 50, tableRows: 3, tableCols: 3 },
      );
      const badge = sc.presentation.slides[1]?.elements.find((e) => e.type === 'shape') ?? sc.presentation.slides[1]?.elements[0];
      if (badge) badge.link = { kind: 'url', url: seed.portalUrl };
    },
    check: (sc) => {
      const { cover, second } = deckSlides(sc.presentation, prefix, seed);
      const contentSlides = sc.presentation.slides.filter((s) => s.id !== cover?.id);
      const hasChart = contentSlides.some((s) => hasElement(s, 'chart'));
      const hasTable = contentSlides.some((s) => hasElement(s, 'table'));
      const linkOk = hasElement(second, 'shape', (el) => isBadge(el, prefix, seed) && linksToUrl(el, seed.portalUrl));
      return hasChart && hasTable && linkOk
        ? { passed: true, detail: 'Đã tích hợp đầy đủ Biểu đồ, Bảng và Siêu liên kết.' }
        : { passed: false, detail: `Biểu đồ trên trang nội dung: ${hasChart ? 'đạt' : 'chưa đạt'}. Bảng trên trang nội dung: ${hasTable ? 'đạt' : 'chưa đạt'}. Hình “${seed.badgeText}” liên kết tới “${seed.portalUrl}”: ${linkOk ? 'đạt' : 'chưa đạt'}.` };
    },
  };

  const t3: MosPptProject['tasks'][number] = {
    id: `${prefix}-t3`,
    domainId: 'ppt-motion',
    title: version === '2016'
      ? 'Tự động chuyển trang theo giây và chuỗi 2 Hoạt hình liên tiếp trên Slide 2'
      : 'Chuyển cảnh Morph tự động theo giây và chuỗi 2 Hoạt hình trên Slide 2',
    titleEn: version === '2016'
      ? 'Timed slide transitions and 2-step Animation sequence on Slide 2'
      : 'Timed Morph transitions and 2-step Animation sequence on Slide 2',
    instruction: version === '2016'
      ? `Thiết lập chuyển cảnh Fade với tự động chuyển trang sau >= 4 giây cho toàn bộ slide và gắn ít nhất 2 bước hoạt hình trên Slide 2 (“${seed.s2Title}”).`
      : `Thiết lập chuyển cảnh Morph kèm tự động chuyển trang sau >= 4 giây cho mọi slide và gắn tối thiểu 2 bước hoạt hình trên Slide 2 (“${seed.s2Title}”).`,
    instructionEn: version === '2016'
      ? `Apply Fade transition with Advance After >= 4s on all slides and add at least 2 animations on Slide 2 (“${seed.s2Title}”).`
      : `Apply Morph transition with Advance After >= 4s on all slides and add at least 2 animations on Slide 2 (“${seed.s2Title}”).`,
    ribbonPath: 'Chuyển tiếp → ô “Sau:” >= 4s → Áp dụng tất cả · Hoạt hình (×2)',
    hint: `Chọn ${version === '2016' ? 'Mờ dần (Fade)' : 'Biến đổi (Morph)'}, đặt thời gian tự chuyển >= 4 giây, bấm Áp dụng tất cả; trên Slide 2 gắn hoạt hình cho 2 đối tượng.`,
    points: 20,
    solution: {
      steps: [
        `Mở thẻ Chuyển tiếp → chọn hiệu ứng ${version === '2016' ? 'Mờ dần (Fade)' : 'Biến đổi (Morph)'}.`,
        'Bật ô “Sau:” (Advance Slide After) đặt tối thiểu 4 giây rồi bấm Áp dụng tất cả.',
        'Trên Slide 2, gắn lần lượt hiệu ứng Hoạt hình cho khung nội dung và thẻ hình điểm nhấn.',
      ],
      examTrap: 'Cần đủ ít nhất 2 hoạt hình trên Slide 2 và tự động chuyển trang >= 4s áp cho toàn bộ slide.',
      verifyTip: 'Mọi slide có lịch tự chuyển >= 4s và Slide 2 hiển thị 2 mốc thứ tự hoạt hình.',
    },
    applySampleSolution: (sc) => {
      const trType = version === '2016' ? 'fade' : 'morph';
      for (const slide of sc.presentation.slides) {
        slide.transition = { type: trType, duration: 1, advanceAfterSeconds: 5 };
      }
      const els = sc.presentation.slides[1]?.elements ?? [];
      if (els[0]) els[0].animation = { type: 'fade-in', duration: 0.5, delay: 0 };
      if (els[1]) els[1].animation = { type: 'zoom-in', duration: 0.5, delay: 0.2 };
    },
    check: (sc) => {
      const needType = version === '2016' ? 'fade' : 'morph';
      const transOk = sc.presentation.slides.every(
        (s) => s.transition.type === needType && (s.transition.advanceAfterSeconds ?? 0) >= 4,
      );
      const animOk = countAnimations(deckSlides(sc.presentation, prefix, seed).second?.elements ?? []) >= 2;
      return transOk && animOk
        ? { passed: true, detail: 'Đã thiết lập chuyển cảnh tự động >= 4s và chuỗi 2 hoạt hình trên Slide 2.' }
        : { passed: false, detail: `Cần áp chuyển tiếp ${version === '2016' ? 'Mờ dần (Fade)' : 'Biến đổi (Morph)'} tự chuyển >= 4s toàn bài và >= 2 hoạt hình ở Slide 2.` };
    },
  };

  const t4: MosPptProject['tasks'][number] = {
    id: `${prefix}-t4`,
    domainId: 'ppt-deliver',
    title: 'Tạo Bài chiếu tùy biến (Custom Show) VIP và bật chế độ lặp Kiosk',
    titleEn: 'Create a VIP Custom Slide Show and enable Kiosk looping',
    instruction: 'Tạo một bộ Bài chiếu tùy biến (Custom Show) gồm ít nhất 2 trang chiếu chính và bật thiết lập trình chiếu Lặp liên tục / Kiosk.',
    instructionEn: 'Create a Custom Show containing at least 2 slides and enable continuous looping / Kiosk show settings.',
    ribbonPath: 'Trình chiếu (Slide Show) → Bài chiếu tùy biến · Thiết lập trình chiếu',
    hint: 'Trong thẻ Trình chiếu, tạo 1 Custom Show có từ 2 slide trở lên, rồi mở Thiết lập trình chiếu bật Lặp liên tục (Loop / Kiosk).',
    points: 20,
    solution: {
      steps: [
        'Mở thẻ Trình chiếu (Slide Show) → bấm Bài chiếu tùy biến (Custom Slide Show).',
        'Bấm Thêm để tạo bộ chiếu mới, tích chọn tối thiểu 2 trang chiếu đầu tiên rồi bấm Đóng.',
        'Bấm Thiết lập trình chiếu (Set Up Slide Show) → bật Lặp liên tục đến khi bấm Esc (hoặc chế độ Tự chạy ở ki-ốt (Kiosk)).',
      ],
      examTrap: 'Một bộ Custom Show chỉ có 1 trang duy nhất sẽ chưa đạt điều kiện tối thiểu 2 trang của câu này.',
      verifyTip: 'Danh sách Custom Show có bộ chiếu >= 2 slide và chế độ lặp trình chiếu đã kích hoạt.',
    },
    applySampleSolution: (sc) => {
      const ids = sc.presentation.slides.slice(0, 3).map((s) => s.id);
      sc.presentation.customShows = [{ id: `${prefix}-cs`, name: 'VIP Executive', slideIds: ids }];
      sc.presentation.showSettings = { showType: 'kiosk', loop: true, useTimings: true };
    },
    check: (sc) => {
      const csOk = (sc.presentation.customShows ?? []).some((c) => c.slideIds.length >= 2);
      const loopOk = Boolean(sc.presentation.showSettings?.loop || sc.presentation.showSettings?.showType === 'kiosk');
      return csOk && loopOk
        ? { passed: true, detail: 'Đã tạo bộ Custom Show và cấu hình trình chiếu tự động lặp Kiosk.' }
        : { passed: false, detail: 'Cần tạo Custom Show (>= 2 slide) và bật Lặp liên tục / Kiosk trong Thiết lập trình chiếu.' };
    },
  };

  const t5: MosPptProject['tasks'][number] = orderIdx % 2 === 0
    ? {
        id: `${prefix}-t5`,
        domainId: 'ppt-manage',
        title: `Tổ chức tối thiểu 2 Phần (Sections), ẩn trang phụ lục và gắn hình mờ CONFIDENTIAL`,
        titleEn: 'Add 2 Sections, hide appendix slide & apply CONFIDENTIAL watermark',
        instruction: `Chia bài thuyết trình thành ít nhất 2 Phần (Sections), ẩn trang phụ lục “${seed.s4Title}” (Slide 4) và bật đóng dấu hình mờ “CONFIDENTIAL”.`,
        instructionEn: `Organize the presentation into at least 2 Sections, hide the appendix slide “${seed.s4Title}” (Slide 4), and enable a “CONFIDENTIAL” watermark.`,
        copyTokens: ['CONFIDENTIAL', seed.sectionLabel],
        ribbonPath: 'Trang đầu → Phần (×2) · Ẩn Slide 4 · Trang đầu → Tính năng → Hình mờ bản quyền',
        hint: 'Tạo 2 Section trong thẻ Trang đầu, ẩn Slide 4 và bật Hình mờ CONFIDENTIAL.',
        points: 20,
        solution: {
          steps: [
            'Trên thẻ Trang đầu → Phần (Section) → tạo tối thiểu 2 Phần tách biệt cho phần mở đầu và nội dung.',
            `Chọn Slide 4 (“${seed.s4Title}”) và bật Ẩn slide (Hide Slide).`,
            'Vào thẻ Trang đầu → Tính năng → Hình mờ bản quyền → bật đóng dấu chữ “CONFIDENTIAL”.',
          ],
          formulaOrValue: 'CONFIDENTIAL',
          examTrap: 'Đề yêu cầu tối thiểu 2 Section chứ không chỉ 1 Section đơn lẻ.',
          verifyTip: 'Có từ 2 Section trở lên, Slide 4 được đánh dấu ẩn và hình mờ CONFIDENTIAL đã bật.',
        },
        applySampleSolution: (sc) => {
          sc.presentation.sections = [
            { id: `${prefix}-s1`, name: 'Tổng quan' },
            { id: `${prefix}-s2`, name: seed.sectionLabel },
          ];
          if (sc.presentation.slides[3]) sc.presentation.slides[3].hidden = true;
          sc.presentation.watermark = { enabled: true, text: 'CONFIDENTIAL', opacity: 0.18 };
        },
        check: (sc) => {
          const secOk = (sc.presentation.sections?.length ?? 0) >= 2;
          const hidOk = Boolean(deckSlides(sc.presentation, prefix, seed).appendix?.hidden);
          const wmOk = Boolean(sc.presentation.watermark?.enabled && foldSlide(sc.presentation.watermark.text ?? '').includes('confidential'));
          return secOk && hidOk && wmOk
            ? { passed: true, detail: 'Đã phân tách 2 Section, ẩn trang phụ lục và đóng dấu CONFIDENTIAL.' }
            : { passed: false, detail: 'Cần đủ 3 thao tác: tối thiểu 2 Section, ẩn trang phụ lục và bật hình mờ CONFIDENTIAL.' };
        },
      }
    : {
        id: `${prefix}-t5`,
        domainId: 'ppt-deliver',
        title: 'Thiết lập Bản cái phát tay (Handout Master) (6 trang/tờ) và 2 Nhận xét hội đồng kiểm duyệt',
        titleEn: 'Configure 6-slide Handout Master and 2 Review Comments',
        instruction: `Cấu hình bản in tài liệu phát tay trong Bản cái phát tay (Handout Master) hiển thị 6 trang chiếu mỗi tờ kèm đầu trang “${seed.footerBrand}”, đồng thời thêm ít nhất 2 Nhận xét (Comments).`,
        instructionEn: `Set Handout Master to 6 slides per page with header “${seed.footerBrand}” and attach at least 2 Review Comments.`,
        copyTokens: [seed.footerBrand],
        ribbonPath: 'Xem → Bản cái phát tay (Handout Master) (6 trang/tờ) · Xem lại → Nhận xét mới (×2)',
        hint: `Mở Xem → Bản cái phát tay (Handout Master) chọn 6 trang/tờ + nhập “${seed.footerBrand}”, sau đó sang Xem lại tạo 2 Nhận xét.`,
        points: 20,
        solution: {
          steps: [
            'Mở thẻ Xem (View) → bấm chọn Bản cái phát tay (Handout Master).',
            `Chọn bố cục 6 trang chiếu mỗi tờ (6 Slides Per Page) và nhập “${seed.footerBrand}” vào ô Đầu trang.`,
            'Sang thẻ Xem lại (Review) → thêm tối thiểu 2 Nhận xét kiểm duyệt trên các trang chiếu.',
          ],
          formulaOrValue: seed.footerBrand,
          examTrap: 'Chọn đúng bố cục 6 trang/tờ trong Bản cái phát tay (Handout Master) thay vì chỉnh trong Bố cục gốc (Slide Master).',
          verifyTip: 'Bản cái phát tay (Handout Master) lưu 6 slide/trang và toàn bài có từ 2 nhận xét kiểm duyệt trở lên.',
        },
        applySampleSolution: (sc) => {
          sc.presentation.handoutMaster = { slidesPerPage: 6, header: seed.footerBrand };
          if (sc.presentation.slides[0]) {
            sc.presentation.slides[0].comments = [
              { id: `${prefix}-c1`, author: 'Lead', text: 'Kiểm tra số liệu trang 3', createdAt: 1 },
              { id: `${prefix}-c2`, author: 'QA', text: 'Đã đối chiếu thương hiệu', createdAt: 2 },
            ];
          }
        },
        check: (sc) => {
          const hm = sc.presentation.handoutMaster;
          const hmOk = hm?.slidesPerPage === 6 && foldSlide(hm.header ?? '').includes(foldSlide(seed.footerBrand));
          const totalComments = sc.presentation.slides.reduce((sum, s) => sum + (s.comments?.length ?? 0), 0);
          return hmOk && totalComments >= 2
            ? { passed: true, detail: 'Đã cấu hình Bản cái phát tay (Handout Master) 6 trang/tờ và gắn 2 nhận xét hội đồng.' }
            : { passed: false, detail: `Cần đặt Bản cái phát tay (Handout Master) = 6 trang/tờ (đầu trang “${seed.footerBrand}”) và >= 2 Nhận xét.` };
        },
      };

  if (version === '365' && examNumber === 4) return [t1, makeInvestorBriefingTask(prefix, seed), t3, t4, t5];
  if (version === '365' && examNumber === 5) return [t1, makeReviewEvidenceTask(prefix, seed), t3, t4, t5];
  return [t1, t2, t3, t4, t5];
}

export function buildGeneratedPptBank(seeds = PPT_SEEDS, exams: readonly MosExamNumber[] = catalog.exams, assignments: Record<string, string> = {}): MosPptProject[] {
  const out: MosPptProject[] = [];
  const bySlug = new Map(seeds.map(seed => [seed.slug, seed]));
  const versions: MosVersion[] = ['2016', '2019', '365'];

  for (let vIdx = 0; vIdx < versions.length; vIdx++) {
    const version = versions[vIdx];
    for (const examNumber of exams) {
      if (version === '365' && examNumber === 1) continue;
      const examSlot = examNumber <= 5 ? vIdx * 5 + examNumber - 1 : 15 + (examNumber - 6) * 3 + vIdx;
      const assocStart = (examSlot * 3) % seeds.length;
      const expStart = (examSlot * 5 + 1) % seeds.length;

      for (let order = 1; order <= 7; order++) {
        const projId = `ppt-${version}-e${examNumber}-p${order}`;
        const seed = bySlug.get(assignments[projId]) ?? seeds[(assocStart + order - 1) % seeds.length];
        const variant = examSlot * 7 + (order - 1);
        const difficulties = ['Cơ bản', 'Cơ bản', 'Trung bình', 'Trung bình', 'Trung bình', 'Nâng cao', 'Nâng cao'] as const;

        out.push({
          id: projId,
          track: 'powerpoint',
          version,
          examNumber,
          level: 'associate',
          kind: 'slide',
          order,
          title: seed.title,
          titleEn: seed.titleEn,
          fileName: seed.fileName,
          scenario: seed.scenario,
          scenarioEn: seed.scenarioEn,
          minutes: 7,
          difficulty: difficulties[order - 1],
          createStarter: () => buildStarterDeck(seed, projId),
          tasks: makePptAssocTasks(projId, version, variant, seed),
        });
      }

      for (let order = 1; order <= 5; order++) {
        const projId = `ppt-exp-${version}-e${examNumber}-p${order}`;
        const seed = bySlug.get(assignments[projId]) ?? seeds[(expStart + order - 1) % seeds.length];

        const stem = seed.fileName.replace(/\.pptx$/i, '');

        out.push({
          id: projId,
          track: 'powerpoint',
          version,
          examNumber,
          level: 'expert',
          kind: 'slide',
          order,
          title: `${seed.title} (Expert)`,
          titleEn: `${seed.titleEn} (Expert)`,
          fileName: `${stem}_Expert.pptx`,
          scenario: seed.scenario,
          scenarioEn: seed.scenarioEn,
          minutes: 10,
          difficulty: 'Nâng cao',
          createStarter: () => buildStarterDeck(seed, projId),
          tasks: makePptExpertTasks(projId, version, examNumber, examSlot + order - 1, seed),
        });
      }
    }
  }
  return out;
}
