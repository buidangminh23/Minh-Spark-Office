import type { Node as ProseNode } from '@tiptap/pm/model';
import { createSlideFromLayout } from '../../../lib/slideTemplates';
import type { SlideContent } from '../../../lib/storage';
import { titleWithoutExtension } from '../autoTitle';

export type SlideSection = { title: string; bullets: string[] };

const MAX_SLIDES = 15;
const MAX_BULLET_LENGTH = 200;

export function docSlideSections(doc: ProseNode, docName: string): SlideSection[] {
  const sections: SlideSection[] = [];
  let title = titleWithoutExtension(docName);
  let bullets: string[] = [];
  doc.descendants((node) => {
    if (node.type.name === 'heading') {
      if (bullets.length > 0 || sections.length === 0) sections.push({ title, bullets });
      title = node.textContent.trim() || 'Slide';
      bullets = [];
      return false;
    }
    if (node.type.name === 'paragraph') {
      const text = node.textContent.trim();
      if (text && text.length < MAX_BULLET_LENGTH) bullets.push(text);
      return false;
    }
    return true;
  });
  if (bullets.length > 0 || sections.length === 0) sections.push({ title, bullets });
  return sections.slice(0, MAX_SLIDES);
}

export function buildSlideContent(sections: SlideSection[], docName: string): SlideContent {
  const title = titleWithoutExtension(docName);
  const slides = sections.map((section, index) => {
    const slide = createSlideFromLayout(index === 0 ? 'title' : 'title-content', index, 'office-classic', section.title);
    if (index > 0 && section.bullets.length > 0) {
      slide.elements.push({
        id: `el-body-${Date.now()}-${index}`,
        type: 'text',
        x: 10,
        y: 28,
        width: 80,
        height: 60,
        text: section.bullets.slice(0, 5).map((bullet) => `\u2022 ${bullet}`).join('\n\n'),
        fontSize: 20,
        color: '#334155',
        textAlign: 'left',
      });
    }
    return slide;
  });
  return { kind: 'slide', presentation: { slides, themeId: 'office-classic', aspectRatio: '16:9', title, author: 'Office 23' } };
}
