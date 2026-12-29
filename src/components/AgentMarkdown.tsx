import ReactMarkdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';

// Agent output can contain repository or third-party Markdown. Never fetch its
// images automatically or let links navigate the privileged application window.
const outputComponents: Components = {
  img: ({ alt }) => <span>{alt || '[Image]'}</span>,
  a: ({ href, children }) => {
    if (!href || !/^https?:\/\//i.test(href)) return <>{children}</>;
    try {
      const url = new URL(href);
      if (url.username || url.password) return <>{children}</>;
      return (
        <a href={url.href} title={url.href} target="_blank" rel="noopener noreferrer">
          {children}
        </a>
      );
    } catch {
      return <>{children}</>;
    }
  },
};

export function AgentMarkdown({ text }: { text: string }) {
  return <ReactMarkdown components={outputComponents} remarkPlugins={[remarkGfm]}>{text}</ReactMarkdown>;
}
