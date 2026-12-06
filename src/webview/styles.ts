/** Colours are Drawdy's theme tokens, which load before this sheet. */

export const PANEL_CSS = `
* { box-sizing: border-box; }
html, body { margin: 0; height: 100%; overflow: hidden; }
body {
    --sans: system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
    --mono: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    --hover: var(--dd-interaction-hover);
    --shade: color-mix(in srgb, var(--dd-text-primary) 14%, transparent);
    /* GitHub's state colours, drawn toward the text colour so each reads on white and on dark. */
    --open: color-mix(in oklab, #2da44e 78%, var(--dd-text-primary));
    --merged: color-mix(in oklab, #8957e5 78%, var(--dd-text-primary));
    --closed: color-mix(in oklab, #e5534b 78%, var(--dd-text-primary));
    --draft: var(--dd-text-secondary);
    /* A state tile's mark, drawn toward the text colour so it reads on its tint in light and stays lime or amber on dark. */
    --lime-mark: color-mix(in oklab, var(--dd-accent) 45%, var(--dd-text-primary));
    --amber: var(--dd-status-warning);
    --amber-mark: color-mix(in oklab, var(--dd-status-warning) 55%, var(--dd-text-primary));
    --danger-ink: color-mix(in oklab, var(--dd-status-danger) 70%, var(--dd-text-primary));
    /* Drawdy's lime drawn toward the text colour, so a turning mark reads on white too and stays lime on dark. */
    --turning: color-mix(in oklab, var(--dd-accent) 70%, var(--dd-text-primary));
    --line: var(--dd-border-medium);
    display: flex; flex-direction: column;
    font: 400 13px/18px var(--sans);
    background: var(--dd-surface-panel); color: var(--dd-text-primary);
    -webkit-font-smoothing: antialiased;
}
button, input, textarea { font: inherit; color: inherit; margin: 0; }
button { cursor: pointer; }
h1, h2, p, ul, ol { margin: 0; padding: 0; }
ul, ol { list-style: none; }
[hidden] { display: none !important; }
.i { flex: none; display: block; }
.num { font-variant-numeric: tabular-nums; }
.grow { flex: 1; min-width: 0; }
.nowrap { white-space: nowrap; }
code { font-family: var(--mono); font-size: 11.5px; padding: 0 3px; border-radius: 4px; background: color-mix(in srgb, currentColor 9%, transparent); }
.sr { position: absolute; width: 1px; height: 1px; margin: -1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
.offscreen { position: fixed; left: -9999px; top: 0; opacity: 0; }
/* The ring sits inside rows and list buttons, over their fill; outside other controls. */
:focus-visible { outline: 2px solid var(--dd-focus-ring); outline-offset: 2px; }
.row:focus-visible, .account:focus-visible, .more-btn:focus-visible, .topic-head:focus-visible, .summary:focus-visible, .disclose:focus-visible, .links .link:focus-visible { outline-offset: -2px; }
.row:focus-visible { background: var(--hover); }
.screen, .view { flex: 1; min-height: 0; display: flex; flex-direction: column; }

.bar { flex: none; height: 44px; display: flex; align-items: center; gap: 2px; padding: 0 8px 0 6px; border-bottom: 1px solid var(--line); }
.bar h1 { min-width: 0; margin-left: 4px; display: flex; align-items: center; gap: 6px; font: 600 14px/20px var(--sans); white-space: nowrap; }
.bar h1 .t { overflow: hidden; text-overflow: ellipsis; }
.bar h1 .i { color: var(--dd-text-secondary); }
.bar h1 .dim { margin-left: 4px; font-weight: 500; color: var(--dd-text-secondary); }
.icon-btn { flex: none; width: 28px; height: 28px; display: grid; place-items: center; padding: 0; border: 0; border-radius: var(--dd-radius-md); background: transparent; color: var(--dd-text-secondary); }
.icon-btn:hover:not(:disabled) { background: var(--hover); color: var(--dd-text-primary); }
.icon-btn:disabled { opacity: .4; cursor: default; }
/* The control whose confirm is open: pressed, and off without the faded look. */
.icon-btn.pressed, .icon-btn.pressed:disabled { opacity: 1; background: var(--shade); color: var(--dd-text-primary); }
.text-btn { flex: none; height: 28px; display: inline-flex; align-items: center; gap: 6px; padding: 0 8px; border: 0; border-radius: var(--dd-radius-md); background: transparent; font: 500 12px/16px var(--sans); color: var(--dd-text-secondary); }
.text-btn:hover { background: var(--hover); color: var(--dd-text-primary); }

.top { flex: none; padding: 12px; }
.field { position: relative; display: block; }
.field > .i { position: absolute; left: 11px; top: 11px; color: var(--dd-text-secondary); pointer-events: none; }
.field input { display: block; width: 100%; height: 36px; padding: 0 32px 0 33px; font: 400 13px/18px var(--sans); background: var(--dd-interaction-subtle); border: 1px solid var(--dd-border-strong); border-radius: var(--dd-radius-lg); outline: none; transition: border-color .1s, background-color .1s; }
.field input::placeholder { color: var(--dd-text-secondary); }
.field input:focus { border-color: var(--dd-focus-ring); background: var(--dd-interaction-active); box-shadow: 0 0 0 1px var(--dd-focus-ring); }
.field.invalid input { border-color: var(--danger-ink); box-shadow: 0 0 0 1px var(--danger-ink); }
.field .clear { position: absolute; right: 5px; top: 5px; width: 26px; height: 26px; }
.field input[type=password] { letter-spacing: .08em; }
.field input[type=password]:placeholder-shown { letter-spacing: normal; }
.top .err-text { margin-top: 8px; }

/* Scroll shadows show only while there is more to scroll: the local gradients cover them at each end. */
.scroll { flex: 1; min-height: 0; overflow-y: auto;
    --bg: var(--dd-surface-panel);
    background:
        linear-gradient(var(--bg) 30%, transparent) top / 100% 24px no-repeat local,
        linear-gradient(transparent, var(--bg) 70%) bottom / 100% 24px no-repeat local,
        linear-gradient(var(--shade), transparent) top / 100% 8px no-repeat scroll,
        linear-gradient(transparent, var(--shade)) bottom / 100% 8px no-repeat scroll; }
.scroll::-webkit-scrollbar { display: none; }
.list { padding: 0 4px 8px; }
.label { flex: none; display: flex; align-items: baseline; justify-content: space-between; gap: 8px; padding: 0 12px 6px; font: 500 11px/16px var(--sans); color: var(--dd-text-secondary); }
.label b { font-weight: 600; color: var(--dd-text-primary); }
.label .lc { display: inline-flex; align-items: baseline; gap: 6px; min-width: 0; }
.label .num { font-weight: 500; color: var(--dd-text-secondary); }
.label .cap { font-weight: 500; }
.label.filtering .cap { margin-right: 26px; }
.group { position: sticky; top: 0; z-index: 1; display: flex; align-items: baseline; gap: 6px; margin: 0 -4px; padding: 10px 12px 6px; background: var(--dd-surface-panel); font: 600 11px/16px var(--sans); letter-spacing: .01em; }
.group .num { font-weight: 500; color: var(--dd-text-secondary); }
.group:first-child { padding-top: 2px; }
.group.ghost { position: static; margin: 0; padding: 2px 8px 6px; color: transparent; }
.row { width: 100%; display: grid; grid-template-columns: 16px minmax(0, 1fr) auto; column-gap: 10px; align-items: start; padding: 8px; border: 0; border-radius: var(--dd-radius-lg); background: transparent; text-align: left; color: var(--dd-text-primary); }
.row:hover, .row.active { background: var(--hover); }
.row .lead { height: 18px; display: grid; place-items: center; color: var(--dd-text-secondary); }
.row .title { font-weight: 500; overflow-wrap: anywhere; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
.row .title code { font-weight: 400; line-height: 1; }
.row .meta { grid-column: 2; margin-top: 2px; font: 400 12px/16px var(--sans); color: var(--dd-text-secondary); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.row .meta .dot { margin: 0 4px; }
.row .draft-word { font-weight: 500; color: var(--dd-text-primary); }
.row .end { height: 18px; display: flex; align-items: center; gap: 4px; font: 500 12px/16px var(--sans); font-variant-numeric: tabular-nums; }
.row .end > .i { color: var(--open); }
.row .end .count { min-width: 3ch; text-align: right; }
.row .end .slot { width: 22px; display: flex; justify-content: flex-end; }
.row.one { align-items: center; padding: 9px 8px; }
.row.one .title { display: block; white-space: nowrap; text-overflow: ellipsis; }
.row .owner { font-weight: 400; color: var(--dd-text-secondary); }
.swatch { width: 8px; height: 8px; border-radius: 999px; background: var(--c); box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--dd-text-primary) 12%, transparent); }
.kbd { display: inline-grid; place-items: center; height: 20px; min-width: 20px; padding: 0 4px; border: 1px solid var(--dd-border-strong); border-radius: 5px; color: var(--dd-text-secondary); }
.state-open { color: var(--open); } .state-merged { color: var(--merged); } .state-closed { color: var(--closed); } .state-draft { color: var(--draft); }
.nomatch { padding: 18px 12px 0; font: 400 12px/18px var(--sans); color: var(--dd-text-secondary); }
.nomatch b { font-weight: 600; color: var(--dd-text-primary); }
.nomatch + .list { padding-top: 10px; }
.notice-wrap { flex: none; padding: 0 12px 10px; }
.more-btn { width: 100%; display: flex; align-items: center; gap: 10px; height: 34px; padding: 0 8px; border: 0; border-radius: var(--dd-radius-lg); background: transparent; font: 500 12px/16px var(--sans); color: var(--dd-text-secondary); text-align: left; }
.more-btn:hover { background: var(--hover); color: var(--dd-text-primary); }
.more-btn .spin { color: var(--turning); }

[aria-busy="true"].list { animation: appear .12s ease-out .15s both; }
.sk { display: block; height: 10px; border-radius: 4px; background: var(--dd-control-surface); animation: pulse 1.1s ease-in-out infinite alternate; }
.sk-row { height: 36px; display: grid; grid-template-columns: 16px minmax(0, 1fr) 24px; column-gap: 10px; align-items: center; padding: 0 8px; }
.sk-row.two { height: 52px; align-items: start; padding: 11px 8px 0; }
.sk-row .sk.circle { width: 14px; height: 14px; border-radius: 999px; }
.sk-row .sk.count { width: 22px; justify-self: end; }
.sk-row .lines { display: grid; gap: 8px; }
@keyframes appear { from { opacity: 0; } }
@keyframes pulse { to { opacity: .45; } }

.foot { flex: none; padding: 6px 4px; border-top: 1px solid var(--line); }
.account { width: 100%; display: grid; grid-template-columns: 28px minmax(0, 1fr) 16px; column-gap: 10px; align-items: center; padding: 6px 8px; border: 0; border-radius: var(--dd-radius-lg); background: transparent; text-align: left; }
.account:hover { background: var(--hover); }
.account > .i { color: var(--dd-text-secondary); }
.account .words { min-width: 0; }
.account .t { display: block; font: 500 12px/16px var(--sans); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.account .n { display: block; font: 400 11px/16px var(--sans); color: var(--dd-text-secondary); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.tile { flex: none; width: 28px; height: 28px; display: grid; place-items: center; border-radius: var(--dd-radius-md); background: var(--dd-control-surface-subtle); color: var(--dd-text-secondary); }
.tile.saved { background: var(--dd-accent-subtle); color: var(--lime-mark); }
.tile.warn { background: var(--dd-status-warning-subtle); color: var(--amber-mark); }
.tile.bad { background: color-mix(in srgb, var(--dd-status-danger) 14%, transparent); color: var(--danger-ink); }

/* One lime lead per screen. */
.btn { flex: none; height: 30px; display: inline-flex; align-items: center; justify-content: center; gap: 6px; padding: 0 12px; border: 1px solid var(--dd-border-strong); border-radius: var(--dd-radius-md); background: var(--dd-surface-panel); font: 500 12px/16px var(--sans); color: var(--dd-text-primary); white-space: nowrap; }
.btn:hover:not(:disabled) { background: var(--dd-surface-section); }
.btn.primary, .btn.next { border-color: transparent; background: var(--dd-accent); color: var(--dd-on-accent); }
.btn.primary:hover:not(:disabled):not([aria-disabled="true"]), .btn.next:hover:not(:disabled) { background: var(--dd-accent-hover, var(--dd-accent)); }
.btn.lg { height: 36px; border-radius: var(--dd-radius-lg); font-size: 13px; }
.btn.wide { width: 100%; }
.btn.square { width: 30px; padding: 0; }
.btn.next .i { stroke-width: 2.5; }
.btn:disabled { opacity: .4; cursor: default; }
/* Busy keeps the button's look: checking, not off. */
.btn[aria-disabled="true"] { cursor: default; }
.spin { animation: spin .8s linear infinite; }
@keyframes spin { to { transform: rotate(360deg); } }

.notice { display: grid; grid-template-columns: 16px minmax(0, 1fr); column-gap: 10px; padding: 9px 12px; border-radius: var(--dd-radius-lg); background: var(--dd-surface-section); font: 400 12px/18px var(--sans); }
.notice > .i { margin-top: 1px; color: var(--dd-text-secondary); }
.notice.warn > .i:not(.warn-mark) { color: var(--amber-mark); }
.notice.bad > .i { color: var(--danger-ink); }
.notice .nt { font-weight: 600; }
.notice .acts { display: flex; gap: 6px; margin-top: 8px; }
.notice.quiet { grid-template-columns: 14px minmax(0, 1fr); column-gap: 8px; padding: 8px 10px; font-size: 11.5px; line-height: 16px; color: var(--dd-text-secondary); }
.notice.quiet > .i { margin-top: 1px; }
.copy-gap { margin-top: 8px; }

.empty { padding: 36px 24px 0; display: grid; justify-items: center; text-align: center; }
.empty .tile { width: 36px; height: 36px; border-radius: 999px; margin-bottom: 12px; }
.empty h2 { font: 600 13px/18px var(--sans); }
.empty p { margin-top: 4px; max-width: 248px; font: 400 12px/18px var(--sans); color: var(--dd-text-secondary); }
.empty .acts { margin-top: 14px; display: flex; gap: 6px; }
.empty .copy-wrap { width: 100%; margin-top: 24px; text-align: left; }

.copy { display: flex; align-items: center; gap: 4px; }
.url { flex: 1; min-width: 0; padding: 5px 8px; border: 1px solid var(--line); border-radius: var(--dd-radius-md); background: var(--dd-surface-section); font: 11px/16px var(--mono); user-select: all; -webkit-user-select: all; cursor: text; }
.url .clamp { display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
.copy-btn .check, .copy-btn.done .copy-mark { display: none; }
.copy-btn.done .check { display: block; }
.copy-btn.done, .copy-btn.done:hover:not(:disabled) { color: var(--add); }

.body { flex: 1; min-height: 0; overflow-y: auto; padding: 14px 12px 12px; display: flex; flex-direction: column; gap: 14px; }
.body > * { flex: none; }
.lead-text { font: 400 12px/18px var(--sans); color: var(--dd-text-secondary); }
.steps-howto { display: grid; gap: 10px; counter-reset: s; }
.steps-howto > li { counter-increment: s; display: grid; grid-template-columns: 20px minmax(0, 1fr); column-gap: 10px; font: 400 12px/18px var(--sans); }
.steps-howto > li::before { content: counter(s); width: 20px; height: 20px; margin-top: -1px; display: grid; place-items: center; border-radius: 999px; background: var(--dd-control-surface-subtle); font: 600 11px/1 var(--sans); color: var(--dd-text-secondary); }
.steps-howto b, .points b { font-weight: 600; }
.steps-howto .copy, .steps-howto .scopes { grid-column: 2; margin-top: 6px; }
.scopes { display: flex; flex-wrap: wrap; gap: 4px; }
.scope { display: inline-block; padding: 1px 7px; border: 1px solid var(--line); border-radius: 999px; background: var(--dd-surface-section); font: 500 11px/16px var(--sans); }
.points .scope { vertical-align: 1px; }
.tfoot { flex: none; display: grid; gap: 8px; padding: 12px; border-top: 1px solid var(--line); }
.fine { display: grid; grid-template-columns: 14px minmax(0, 1fr); column-gap: 8px; font: 400 11px/16px var(--sans); color: var(--dd-text-secondary); }
.fine .i { margin-top: 1px; }
.err-text { display: grid; grid-template-columns: 14px minmax(0, 1fr); column-gap: 6px; font: 400 12px/17px var(--sans); color: var(--danger-ink); }
.err-text .i { margin-top: 1.5px; }
.list-err { flex: none; padding: 0 12px 8px; }
/* Try again follows the words: at the end of their last line, else under it; the words keep the full width. As tall as
   the line, so its fill and ring stay off the line above; ::after keeps the click target 24 px tall. */
.list-err .text-btn { position: relative; float: right; height: 17px; margin: 0 -8px 0 8px; outline-offset: -1px; }
.list-err .text-btn::after { content: ""; position: absolute; inset: -3.5px 0; }
.account-card { display: grid; grid-template-columns: 28px minmax(0, 1fr); column-gap: 10px; padding: 12px; border: 1px solid var(--line); border-radius: var(--dd-radius-lg); }
.account-card.known { align-items: center; }
.account-card .who { font: 600 13px/18px var(--sans); overflow-wrap: anywhere; }
.account-card .what { font: 400 12px/18px var(--sans); color: var(--dd-text-secondary); }
.account-card .acts { grid-column: 2; display: flex; align-items: center; gap: 6px; margin-top: 10px; }
.account-card .acts .ask { flex: 1; }
.account-card .err-text { grid-column: 2; margin-top: 8px; }
.account-card .access-note { grid-column: 1 / -1; margin-top: 12px; }
.sub { display: grid; gap: 6px; font: 400 12px/18px var(--sans); color: var(--dd-text-secondary); }
.disclose { display: flex; align-items: center; gap: 6px; width: calc(100% + 12px); margin: -6px -6px -8px; padding: 6px; border: 0; border-radius: var(--dd-radius-md); background: transparent; font: 500 12px/16px var(--sans); color: var(--dd-text-secondary); text-align: left; }
.disclose:hover { background: var(--hover); color: var(--dd-text-primary); }

.ask { display: flex; align-items: center; gap: 4px; transform-origin: 100% 50%; animation: ask .12s ease-out; }
.ask p { flex: 1; min-width: 0; margin-right: 6px; font: 400 12px/16px var(--sans); }
.ask p span { display: block; color: var(--dd-text-secondary); }
.ask p span:first-child { color: var(--dd-text-primary); font-weight: 500; }
.yes, .no { flex: none; width: 28px; height: 28px; display: grid; place-items: center; padding: 0; border: 0; border-radius: var(--dd-radius-md); }
.yes .i, .no .i { stroke-width: 2.5; }
.yes { color: var(--add); background: color-mix(in srgb, var(--add) 14%, transparent); }
.yes:hover { background: color-mix(in srgb, var(--add) 26%, transparent); }
.no { color: var(--del); background: color-mix(in srgb, var(--del) 14%, transparent); }
.no:hover { background: color-mix(in srgb, var(--del) 26%, transparent); }
@keyframes ask { from { opacity: 0; transform: scale(.96); } }

.guide { flex: 1; min-height: 0; overflow-y: auto; padding-bottom: 12px; }
.guide > .lead-text { padding: 14px 12px 12px; }
.topic { border-top: 1px solid var(--line); }
.topic:last-child { border-bottom: 1px solid var(--line); }
.topic h2 { font: inherit; }
.topic-head { width: 100%; display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 11px 12px; border: 0; border-radius: var(--dd-radius-lg); background: transparent; font: 600 13px/18px var(--sans); text-align: left; }
.topic-head:hover { background: var(--hover); }
.topic-head .i { color: var(--dd-text-secondary); }
.topic-body { padding: 2px 12px 14px; display: grid; gap: 10px; }
.points { display: grid; gap: 8px; font: 400 12px/18px var(--sans); }
.points > li { position: relative; padding-left: 14px; }
.points > li::before { content: ""; position: absolute; left: 2px; top: 7px; width: 4px; height: 4px; border-radius: 999px; background: var(--dd-text-secondary); }
.points .copy { margin-top: 6px; }
.aside { font: 400 11px/16px var(--sans); color: var(--dd-text-secondary); }

.load { padding: 12px; display: flex; flex-direction: column; gap: 14px; }
.load > * { flex: none; }
.steps { display: grid; gap: 10px; }
.steps > li { display: grid; grid-template-columns: 16px minmax(0, 1fr) auto; column-gap: 10px; font: 400 13px/18px var(--sans); }
.steps > li.todo { color: var(--dd-text-secondary); }
.steps .note { color: var(--dd-text-secondary); }
.steps > li > .i { margin-top: 1px; color: var(--dd-border-strong); }
.steps > li.todo > .i { color: color-mix(in srgb, var(--dd-text-primary) 22%, transparent); }
.steps > li.active > .i { color: var(--turning); }
.steps > li.done > .i { color: var(--dd-on-accent); }
.steps > li.done > .i circle { fill: var(--dd-accent); stroke: var(--dd-accent); }
.steps > li.failed > .i { color: #fff; }
.steps > li.failed > .i circle { fill: var(--dd-status-danger); stroke: var(--dd-status-danger); }
.steps .t-meta { padding-left: 4px; font: 400 12px/18px var(--sans); color: var(--dd-text-secondary); font-variant-numeric: tabular-nums; white-space: nowrap; }
.subrows { grid-column: 2 / -1; display: grid; gap: 4px; margin-top: 6px; animation: rows .18s ease-out .2s both; }
.subrows li { display: grid; grid-template-columns: 12px minmax(0, 1fr); column-gap: 8px; align-items: center; font: 400 12px/16px var(--sans); color: var(--dd-text-secondary); }
.subrows li.done, .subrows li.active, .subrows li.warning, .subrows li.failed { color: var(--dd-text-primary); }
.subrows li.active .i { color: var(--turning); }
.subrows li.active .i circle + circle { fill: currentColor; }
.subrows li.todo .i { color: color-mix(in srgb, var(--dd-text-primary) 22%, transparent); }
.subrows li.warning .i { color: var(--amber-mark); }
.subrows li.failed .i { color: var(--danger-ink); }
@keyframes rows { from { opacity: 0; } }
.file { min-width: 0; overflow: hidden; white-space: nowrap; font: 11.5px/16px var(--mono); }
.file .dir, .subrows li.todo .file { color: var(--dd-text-secondary); }
.subrows li.more { display: block; padding-left: 20px; }
.warnings { border: 1px solid var(--line); border-radius: var(--dd-radius-lg); overflow: hidden; }
.summary { width: 100%; display: grid; grid-template-columns: 16px minmax(0, 1fr) 16px; column-gap: 10px; align-items: center; padding: 8px 10px; border: 0; background: transparent; text-align: left; font: 500 12px/18px var(--sans); }
.summary:hover { background: var(--hover); }
.summary > .i:last-child { color: var(--dd-text-secondary); transition: transform .14s; }
.warnings.open .summary > .i:last-child { transform: rotate(180deg); }
/* Shut, the list is gone from the page's reading order too. */
.warnings-wrap { display: grid; grid-template-rows: 0fr; transition: grid-template-rows .14s ease-in; }
.warnings.open .warnings-wrap { grid-template-rows: 1fr; transition: grid-template-rows .18s ease-out; }
.warnings-list { min-height: 0; overflow: hidden; visibility: hidden; transition: visibility 0s .14s; }
.warnings.open .warnings-list { visibility: visible; transition: none; }
.i.warn-mark { color: #090909; }
.warn-mark path:first-child { fill: var(--amber); stroke: var(--amber); }
.fail-mark { color: #fff; }
.fail-mark circle { fill: var(--dd-status-danger); stroke: var(--dd-status-danger); }
.annotation { display: grid; grid-template-columns: 16px minmax(0, 1fr); column-gap: 10px; padding: 9px 10px; border-top: 1px solid var(--line); }
.annotation .i, .failure .i { margin-top: 1px; }
.annotation .at { font: 600 12px/18px var(--sans); }
.annotation .ad { font: 400 12px/17px var(--sans); color: var(--dd-text-secondary); }
.failure { display: grid; grid-template-columns: 16px minmax(0, 1fr); column-gap: 10px; padding: 10px 12px; border-radius: var(--dd-radius-lg); background: color-mix(in srgb, var(--dd-status-danger) 12%, transparent); }
.failure .at { font: 600 13px/18px var(--sans); }
.failure .ad { margin-top: 2px; font: 400 12px/17px var(--sans); color: var(--dd-text-secondary); }
.fail-block { display: grid; gap: 10px; }
.fail-acts { display: flex; gap: 6px; padding-left: 38px; }

.strip { flex: none; display: flex; align-items: center; gap: 8px; min-height: 48px; padding: 8px 8px 8px 12px; border-bottom: 1px solid var(--line); background: var(--dd-surface-section); font: 400 12px/16px var(--sans); }
.strip .ask { flex: 1; }
.strip.busy { min-height: 36px; color: var(--dd-text-secondary); }
.strip.busy .i { color: var(--turning); }
.strip.busy span { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.strip.bad, .strip.warn { align-items: flex-start; }
.strip.bad > .i:first-child { margin-top: 1px; color: var(--danger-ink); }
.strip.warn > .i:first-child { margin-top: 1px; }
.strip.bad p, .strip.warn p { margin: 1px 0 0; }
.strip.bad .acts { display: flex; gap: 6px; margin-top: 8px; }
.strip.bad > .icon-btn, .strip.warn > .icon-btn { margin-top: -5px; }
.rbody { display: flex; flex-direction: column; }
.rbody > * { flex: none; }
.prhead { padding: 12px; border-bottom: 1px solid var(--line); display: grid; grid-template-columns: minmax(0, 1fr); gap: 6px; }
.prhead.flat { padding: 0; border: 0; }
.prhead .title { font: 600 13px/18px var(--sans); overflow-wrap: anywhere; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
.prhead .title code { font-weight: 500; }
.prmeta { display: flex; align-items: center; gap: 8px; font: 400 12px/16px var(--sans); color: var(--dd-text-secondary); white-space: nowrap; }
.prmeta .who { min-width: 0; overflow: hidden; text-overflow: ellipsis; }
.pill { flex: none; display: inline-flex; align-items: center; gap: 4px; height: 20px; padding: 0 7px 0 5px; border-radius: 999px; font: 600 11px/16px var(--sans); color: #fff; }
.pill.open { background: #1a7f37; } .pill.draft { background: #6e7781; } .pill.merged { background: #8250df; } .pill.closed { background: #cf222e; }
.add { color: var(--add); font-weight: 500; } .del { color: var(--del); font-weight: 500; }
.cardbody { padding: 12px; display: flex; flex-direction: column; gap: 12px; }
.cardbody > * { flex: none; }
.fresh { padding-top: 4px; display: grid; gap: 4px; }
.fresh h2 { font: 600 13px/18px var(--sans); }
.fresh p { font: 400 12px/18px var(--sans); color: var(--dd-text-secondary); }
.cardhead { display: flex; align-items: flex-start; gap: 10px; padding: 12px 12px 0; }
.cardname { flex: 1; min-width: 0; padding-top: 5px; display: flex; flex-wrap: wrap; align-items: center; gap: 4px 6px; font: 600 13px/18px var(--mono); overflow-wrap: anywhere; }
.cardname > span:first-child { min-width: 0; }
.chip { display: inline-block; padding: 0 5px; border-radius: 5px; font: 700 10px/16px var(--sans); letter-spacing: .06em; }
.chip.NEW { background: var(--add-gut); color: var(--add); }
.chip.TESTS { background: var(--blue); color: var(--dd-surface-panel); }
.chip.UNCHANGED { background: var(--dd-control-surface); color: var(--dd-text-primary); }
.path { padding: 2px 12px 0; font: 11.5px/16px var(--mono); color: var(--dd-text-secondary); overflow-wrap: anywhere; }
.links { padding: 12px; display: grid; grid-template-columns: max-content minmax(0, 1fr); column-gap: 12px; row-gap: 2px; align-content: start; }
.links .kind { font: 400 12px/24px var(--sans); color: var(--dd-text-secondary); }
/* No fill on hover, so the string's colour reads on the panel's own background. */
.links .link { justify-self: start; max-width: calc(100% + 6px); margin-left: -6px; padding: 3px 6px; border: 0; border-radius: 6px; background: transparent; text-align: left; font: 12px/18px var(--mono); overflow-wrap: anywhere; text-decoration: underline; text-decoration-color: color-mix(in srgb, currentColor 35%, transparent); text-underline-offset: 3px; }
.links .link:hover { text-decoration-color: currentColor; }
#pr-body.none { font: italic 400 12px/18px var(--sans); color: var(--dd-text-secondary); }
.tools { flex: none; display: flex; align-items: center; gap: 4px; padding: 8px 12px; border-top: 1px solid var(--line); }
.tbtn { height: 30px; padding: 0 10px; border: 0; border-radius: var(--dd-radius-md); background: transparent; font: 500 12px/16px var(--sans); color: var(--dd-text-secondary); }
.tbtn:first-child { margin-left: -6px; }
.tbtn:hover { background: var(--hover); color: var(--dd-text-primary); }
.tbtn.on { background: var(--shade); color: var(--dd-text-primary); }
.pos { min-width: 44px; text-align: center; font: 500 12px/16px var(--sans); font-variant-numeric: tabular-nums; color: var(--dd-text-secondary); }
.pos b { font-weight: 600; color: var(--dd-text-primary); }

/* A tooltip shows at once on the reader's own keyboard focus, never where the panel placed focus. */
[data-tip] { position: relative; }
[data-tip]::after { content: attr(data-tip); position: absolute; bottom: calc(100% + 8px); left: 0; z-index: 5; padding: 3px 8px; border-radius: var(--dd-radius-sm); background: var(--dd-surface-tooltip); color: #fff; font: 400 11.5px/16px var(--sans); letter-spacing: normal; white-space: nowrap; pointer-events: none; opacity: 0; transition: opacity .1s; }
[data-tip]:hover::after { opacity: 1; transition-delay: .4s; }
[data-tip]:focus-visible:not([data-placed])::after { opacity: 1; transition-delay: 0s; }
.bar [data-tip]::after { bottom: auto; top: calc(100% + 6px); }
.bar .grow ~ [data-tip]::after, .tools [data-tip]::after, .copy [data-tip]::after, .field [data-tip]::after { left: auto; right: 0; }
.row .count[data-tip]::after { bottom: auto; left: auto; top: 50%; right: calc(100% + 26px); transform: translateY(-50%); }
.icon-btn.pressed::after, :disabled::after { display: none; }

.view.enter-deeper { animation: deeper .16s ease-out; }
.view.enter-back { animation: back .16s ease-out; }
@keyframes deeper { from { opacity: 0; transform: translateX(8px); } }
@keyframes back { from { opacity: 0; transform: translateX(-8px); } }
@media (prefers-reduced-motion: reduce) {
    *, *::before, *::after { animation: none !important; transition: none !important; }
}
`;

/** Fits GitHub's Markdown styles (`MARKDOWN_CSS`, which loads before this) to the panel. */
export const PANEL_MD_CSS = `
#pr-body { --ink: var(--dd-text-primary); --ink2: var(--dd-text-secondary); --bg: var(--dd-surface-panel); --bg2: var(--dd-surface-section); font-size: 13px; line-height: 20px; overflow-wrap: anywhere; }
#pr-body > :first-child { margin-top: 0; }
#pr-body > :last-child { margin-bottom: 0; }
#pr-body :is(p, blockquote, ul, ol, table, pre, details) { margin-bottom: 12px; }
#pr-body :is(h1, h2, h3, h4, h5, h6) { margin: 16px 0 8px; }
#pr-body h1 { font-size: 16px; } #pr-body h2 { font-size: 15px; } #pr-body h3 { font-size: 14px; }
#pr-body ul, #pr-body ol { padding-left: 1.5em; }
#pr-body ul { list-style: disc; } #pr-body ol { list-style: decimal; }
#pr-body li > p { margin-top: 8px; }
#pr-body hr { margin: 16px 0; }
#pr-body pre { padding: 8px 12px; overflow-x: auto; font-size: 11.5px; line-height: 17px; }
#pr-body pre .l { min-height: 17px; }
#pr-body pre .l.add, #pr-body pre .l.del { margin: 0 -12px; padding: 0 12px; }
#pr-body table { overflow-x: auto; font-size: 12px; }
/* Cells break only between words, so a wide table scrolls sideways rather than splitting its numbers. */
#pr-body th, #pr-body td { padding: 4px 8px; line-height: 18px; overflow-wrap: break-word; }
`;
