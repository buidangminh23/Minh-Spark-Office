import { TableView } from '@tiptap/extension-table';
import type { Node as PMNode } from '@tiptap/pm/model';

export class DocTableView extends TableView {
  update(node: PMNode): boolean {
    if (!super.update(node)) return false;
    const columns = Array.from(this.colgroup.children) as HTMLElement[];
    let column = 0;
    node.firstChild?.forEach((cell) => {
      for (let index = 0; index < cell.attrs.colspan; index += 1, column += 1) {
        if (!cell.attrs.colwidth?.[index] && columns[column]?.style.width) columns[column].style.removeProperty('width');
      }
    });
    return true;
  }
}
