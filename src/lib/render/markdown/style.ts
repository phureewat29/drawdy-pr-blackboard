// GitHub's `markdown-body` styles on the cards' palette; `.md` is the root.
export const MARKDOWN_CSS = `
.md { font: 14px/21px -apple-system, BlinkMacSystemFont, "Segoe UI", "Noto Sans", Helvetica, Arial, sans-serif; color: var(--ink); overflow-wrap: break-word; }
.md > :first-child { margin-top: 0 !important; }
.md > :last-child { margin-bottom: 0 !important; }
.md p, .md blockquote, .md ul, .md ol, .md table, .md pre { margin: 0 0 16px; }
.md h1, .md h2, .md h3, .md h4, .md h5, .md h6 { margin: 24px 0 16px; font-weight: 600; line-height: 1.25; }
.md h1 { font-size: 2em; padding-bottom: .3em; border-bottom: 1px solid var(--md-border); }
.md h2 { font-size: 1.5em; padding-bottom: .3em; border-bottom: 1px solid var(--md-border); }
.md h3 { font-size: 1.25em; } .md h4 { font-size: 1em; } .md h5 { font-size: .875em; } .md h6 { font-size: .85em; color: var(--ink2); }
.md ul, .md ol { padding-left: 2em; }
.md ul ul, .md ul ol, .md ol ol, .md ol ul { margin: 0; }
.md li + li, .md li > ul, .md li > ol { margin-top: .25em; }
.md li > p { margin-top: 16px; margin-bottom: 0; }
.md li.md-task { list-style: none; }
.md li.md-task > .md-box { margin: 0 .3em .2em -1.4em; vertical-align: middle; }
.md-box { display: inline-block; width: 13px; height: 13px; border: 1px solid var(--md-border); border-radius: 3px; background: var(--bg2); opacity: .8; position: relative; }
.md-box.on { background: var(--md-link); border-color: var(--md-link); }
.md-box.on::after { content: ""; position: absolute; left: 3.5px; top: 0.5px; width: 3px; height: 7px; border: solid var(--bg); border-width: 0 2px 2px 0; transform: rotate(45deg); }
.md strong { font-weight: 600; }
.md-link { color: var(--md-link); }
.md code { padding: .2em .4em; margin: 0; font: 85%/1 ui-monospace, SFMono-Regular, "SF Mono", Menlo, Consolas, monospace; background: rgb(129 139 152 / .12); border-radius: 6px; white-space: break-spaces; }
.md pre { padding: 16px; overflow: hidden; background: var(--md-code-bg); border-radius: 6px; font: 12.5px/20px ui-monospace, SFMono-Regular, "SF Mono", Menlo, Consolas, monospace; }
.md pre code { padding: 0; background: transparent; font: inherit; white-space: pre; display: block; }
.md pre .l { min-height: 20px; }
.md pre .l.add { background: var(--add-bg); color: var(--add); margin: 0 -16px; padding: 0 16px; }
.md pre .l.del { background: var(--del-bg); color: var(--del); margin: 0 -16px; padding: 0 16px; }
.md blockquote { padding: 0 1em; color: var(--ink2); border-left: .25em solid var(--md-border); }
.md blockquote > :last-child, .md li > :last-child { margin-bottom: 0; }
.md-alert.note { border-left-color: var(--md-link); } .md-alert.tip { border-left-color: var(--add); } .md-alert.important { border-left-color: var(--k); }
.md-alert.warning { border-left-color: var(--t); } .md-alert.caution { border-left-color: var(--del); }
.md-alert > p:first-child strong { color: var(--ink); }
.md hr { height: .25em; padding: 0; margin: 24px 0; background: var(--md-border); border: 0; }
.md table { border-spacing: 0; border-collapse: collapse; display: block; width: max-content; max-width: 100%; overflow: hidden; }
.md th, .md td { padding: 6px 13px; border: 1px solid var(--md-border); line-height: 21px; }
.md th { font-weight: 600; }
.md tr:nth-child(2n) td { background: var(--md-code-bg); }
.md-chip { display: inline-block; padding: 0 8px; border: 1px solid var(--md-border); border-radius: 6px; font-size: 12px; line-height: 20px; color: var(--ink2); background: var(--md-code-bg); }
.md-details { color: var(--ink); }
.md details { margin: 0 0 16px; } .md summary { cursor: pointer; }
.md .k { color: var(--k); } .md .s { color: var(--s); } .md .n { color: var(--n); } .md .c { color: var(--c); } .md .f { color: var(--f); } .md .t { color: var(--t); }
`;
