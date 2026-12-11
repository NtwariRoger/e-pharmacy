import ReactMarkdown from 'react-markdown';

/**
 * CMS content is Markdown. react-markdown does not render raw HTML by default, so editors cannot
 * inject scripts; links are restricted to http(s), mailto and site-relative URLs.
 */
export function Markdown({ children }: { children: string }) {
  return (
    <div className="prose-sm space-y-3 text-gray-800 [&_a]:text-brand-700 [&_a]:underline [&_h2]:text-lg [&_h2]:font-semibold [&_li]:ml-5 [&_ol]:list-decimal [&_ul]:list-disc">
      <ReactMarkdown
        skipHtml
        urlTransform={(url) => (/^(https?:|mailto:|\/(?![/\\]))/i.test(url) ? url : '')}
      >
        {children}
      </ReactMarkdown>
    </div>
  );
}
