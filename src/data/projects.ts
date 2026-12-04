export interface Project {
  title: string;
  description: string;
  url: string;
  linkLabel: string;
  tags: string[];
}
export const projects: Project[] = [{
  title: 'BehaviorLab——产品行为工作台',
  description: '用多轮对话把需求整理成验收清单。确认标准后，在候选页面逐项操作、截图留证，最后导出验收报告。',
  url: 'https://behavior-release-review.onrender.com/',
  linkLabel: '在线体验',
  tags: ['TypeScript', 'React', 'Playwright', 'SQLite'],
}];
