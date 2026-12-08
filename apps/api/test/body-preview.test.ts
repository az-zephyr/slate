import { describe, expect, it } from 'vitest';
import { bodyPreview } from '../src/domain/cards/shared.js';

describe('bodyPreview', () => {
  it.each([
    [
      'bold and italic',
      '这是更新后的描述。\n\n**支持 Markdown 渲染** 与 *斜体*',
      '这是更新后的描述。 支持 Markdown 渲染 与 斜体',
    ],
    ['headings, quotes, and lists', '## 目标\n- [x] 完成验证\n> 备注信息', '目标 完成验证 备注信息'],
    [
      'links, images, and inline code',
      '参考 [文档](https://example.com) ![截图](a.png) 运行 `pnpm check`',
      '参考 文档 截图 运行 pnpm check',
    ],
    ['fenced code and strikethrough', '~~旧方案~~\n```ts\nconst x = 1;\n```', '旧方案 const x = 1;'],
    ['preserves snake_case identifiers', '更新 foo_bar_baz 字段', '更新 foo_bar_baz 字段'],
  ])('strips markdown syntax for %s', (_label, input, expected) => {
    expect(bodyPreview(input)).toBe(expected);
  });

  it('truncates long text at 140 characters with ellipsis', () => {
    const long = 'a'.repeat(160);
    expect(bodyPreview(long)).toBe(`${'a'.repeat(140)}…`);
  });
});
