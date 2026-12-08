import type { ResumeBlock, ResumeDocument, ResumeInline } from './resume-dsl.ts';

function textElement<K extends keyof HTMLElementTagNameMap>(tag: K, text: string): HTMLElementTagNameMap[K] {
  const element = document.createElement(tag);
  element.textContent = text;
  return element;
}

function appendInline(parent: HTMLElement, tokens: ResumeInline[]): void {
  for (const token of tokens) {
    switch (token.type) {
      case 'text': parent.append(token.text); break;
      case 'break': parent.append(document.createElement('br')); break;
      case 'strong':
      case 'em': parent.append(textElement(token.type, token.text)); break;
      case 'link': {
        const link = textElement('a', token.text);
        link.href = token.href;
        link.rel = 'noopener noreferrer';
        parent.append(link);
        break;
      }
    }
  }
}

function renderBlock(block: ResumeBlock): HTMLElement {
  switch (block.type) {
    case 'company': {
      const heading = document.createElement('h3');
      heading.className = 'resume-company';
      heading.append(textElement('span', block.title), textElement('time', block.date));
      return heading;
    }
    case 'project': return textElement('h4', block.title);
    case 'paragraph': {
      const paragraph = document.createElement('p');
      appendInline(paragraph, block.content);
      return paragraph;
    }
    case 'list': {
      const list = document.createElement('ul');
      for (const tokens of block.items) {
        const item = document.createElement('li');
        appendInline(item, tokens);
        list.append(item);
      }
      return list;
    }
  }
}

export function updateResumePreview(article: HTMLElement, resume: ResumeDocument, phone: string): void {
  const header = article.querySelector('header')!;
  header.querySelector('h1')!.replaceChildren(resume.name, textElement('span', resume.role));

  const email = textElement('a', resume.email);
  email.href = 'mailto:' + resume.email;
  header.querySelector('.resume-contact')!.replaceChildren(email, textElement('span', ' · ' + phone));

  const intro = header.querySelector<HTMLElement>('.resume-intro')!;
  intro.replaceChildren();
  appendInline(intro, resume.intro);

  const sections = resume.sections.map((section) => {
    const element = document.createElement('section');
    element.className = 'resume-section';
    element.append(textElement('h2', section.title), ...section.blocks.map(renderBlock));
    return element;
  });
  article.replaceChildren(header, ...sections);
}
