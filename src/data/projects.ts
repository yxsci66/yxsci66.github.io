export interface Project {
  title: string;
  description: string;
  url: string;
  tags: string[];
}
export const projects: Project[] = [{
  title: '行为评审与验收工作台',
  description: '把需求变成可点选的场景，或对真实网页截图标注。确认验收点后锁版并导出研发交付包，交付后逐条复验候选版本，保存前后截图与结论。',
  url: 'https://github.com/yxsci66/behavior-review-workbench',
  tags: ['TypeScript', 'React', 'Playwright', 'SQLite'],
}];
