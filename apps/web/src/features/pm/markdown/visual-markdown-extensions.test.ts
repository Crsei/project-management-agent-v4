import test from 'node:test';
import assert from 'node:assert/strict';
import { MarkdownManager } from '@tiptap/markdown';
import StarterKit from '@tiptap/starter-kit';
import { WikiLink } from './visual-markdown-extensions.ts';
import { visualSafe } from './visual-markdown-safety.ts';

const manager = new MarkdownManager({ extensions: [StarterKit, WikiLink] });
const roundtrip = (source: string) => manager.serialize(manager.parse(source));

test('visual editing round-trips wiki links without escaping or rewriting them', () => {
  const source = '# 实现项目看板与列表视图\n\n拖拽时高亮目标列并显示插入位置。\n\n上游设计见 [[TASK-002]]，标签见 [[TASK-003|看板任务]]，锚点见 [[DOC-001#intro]]。';
  assert.equal(roundtrip(source), source);
  assert.equal(roundtrip('单行 [[DOC-001#intro]]。'), '单行 [[DOC-001#intro]]。');
});

test('the visual mode boundary allows wiki links and still refuses checklists', () => {
  assert.equal(visualSafe('子任务展示：父项为 [[TASK-003]]。'), true);
  assert.equal(visualSafe('拖拽时高亮目标列并显示插入位置。\n\n子任务展示：父项为 [[TASK-003]]。'), true);
  assert.equal(visualSafe('- [ ] 看板按工作流状态分组'), false);
  assert.equal(visualSafe('| 名称 | 状态 |\n| --- | --- |'), false);
});
