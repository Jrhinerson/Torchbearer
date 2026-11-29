import Markdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { Children, isValidElement } from 'react'
import type { ComponentProps } from 'react'
import { CopyButton } from './MessageActions'

export function PlanningMessage({ children }: { children: string }) {
  return (
    <div className="planning-markdown">
      <Markdown
        remarkPlugins={[remarkGfm]}
        skipHtml
        components={{
          pre: ({ children }) => {
            const code = Children.toArray(children)[0]
            const props = isValidElement<ComponentProps<'code'>>(code)
              ? code.props
              : null
            const text =
              typeof props?.children === 'string' ? props.children : ''
            const language =
              props?.className?.replace('language-', '') || 'Code'
            return (
              <div className="planning-code-block">
                <div className="planning-code-header">
                  <span>{language}</span>
                  {text && (
                    <CopyButton
                      text={text.replace(/\n$/, '')}
                      label="Copy code"
                    />
                  )}
                </div>
                <pre>{children}</pre>
              </div>
            )
          },
          a: ({ href, children }) =>
            href ? (
              <a href={href} target="_blank" rel="noopener noreferrer">
                {children}
              </a>
            ) : (
              <span>{children}</span>
            ),
          img: ({ alt }) => <span>{alt}</span>,
          table: ({ children }) => (
            <div className="planning-table" tabIndex={0}>
              <table>{children}</table>
            </div>
          ),
        }}
      >
        {children}
      </Markdown>
    </div>
  )
}
