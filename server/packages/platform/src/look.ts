// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
// How the server's own pages look: the front page, sign-in, invites, approving a computer, Reach out and
// the legal pages. Light or dark as the system is set, with the colours and the fonts of the
// client's theme (tokens.css), as the dashboard has them. Nothing builds this string, so
// light-dark() is the browser's own (Chrome 123, Safari 17.5, Firefox 120); older ones show the
// default colours.
//
// There is no script on these pages, and no style beside this one: the policy names its hash
// (html.ts). So a page cannot be made to run or look like anything else. The two fonts come from this
// server, where it has the dashboard's files; elsewhere the system's own letters stand in.

/**
 * The two halves of a page (`front`) under each other. For a narrow window, and for large text in a wide one:
 * only a container's width is measured by the size of the text as it is, where someone enlarged that alone.
 */
const ONE_COLUMN = `
.front{grid-template-columns:minmax(0,1fr);gap:1.4rem;max-width:36rem}
.front>.card,.say.alone{grid-column:1;grid-row:auto}
.say,.say.alone{align-self:auto}
.say.top{padding-top:0}
.ticks{margin:1.2rem 0 1rem;font-size:1.08rem}
.front.door>.card{order:-1}
`;
const SOURCE = `
@font-face{font-family:'Bricolage Grotesque';src:url(/fonts/text.woff2) format('woff2');font-weight:200 800;font-display:swap}
@font-face{font-family:'JetBrains Mono';src:url(/fonts/code.woff2) format('woff2');font-weight:100 800;font-display:swap}
:root{color-scheme:light dark;
--surface:light-dark(#f6f7f3,#141a17);--surface-2:light-dark(#fff,#1a221e);--field:light-dark(#fff,#212a25);
--line:light-dark(rgb(23 28 25/.12),rgb(237 239 232/.13));--line-strong:light-dark(rgb(23 28 25/.26),rgb(237 239 232/.24));
--hover:light-dark(rgb(23 28 25/.05),rgb(237 239 232/.07));--wash:light-dark(rgb(23 28 25/.07),rgb(237 239 232/.09));
--ink:light-dark(#171c19,#edefe8);--ink-2:light-dark(#2c3430,#cdd2ca);--ink-dim:light-dark(#535c56,#a9b0a8);
--ink-faint:light-dark(rgb(23 28 25/.55),rgb(237 239 232/.42));
--accent:light-dark(#2f6b00,#c9f25c);--accent-ink:light-dark(#fff,#17200a);--accent-hover:light-dark(#275a00,#d8f985);
--bad:light-dark(#b3261e,#ff7a6b);--bad-soft:light-dark(rgb(220 60 40/.1),rgb(255 122 107/.12));
--link:light-dark(#1d5fa6,#8cc8ff);--focus:light-dark(#1d5fa6,#c9f25c);
--shadow:0 24px 60px light-dark(rgb(40 50 40/.1),rgb(0 0 0/.3));
--sans:'Bricolage Grotesque',ui-sans-serif,system-ui,'Segoe UI',sans-serif;
--mono:'JetBrains Mono',ui-monospace,Menlo,Consolas,monospace}
*{box-sizing:border-box}
body{margin:0;min-height:100vh;display:flex;flex-direction:column;container-type:inline-size;background:var(--surface);color:var(--ink-2);
font:400 1rem/1.55 var(--sans);overflow-wrap:break-word}
a{color:var(--link);text-underline-offset:.18em}
a:hover{color:var(--ink)}
:focus-visible{outline:3px solid var(--focus);outline-offset:3px;border-radius:4px}
h1,h2{margin:0;color:var(--ink);font-weight:720;line-height:1.12;letter-spacing:-.025em;text-wrap:balance}
h1{font-size:1.9rem}h2{font-size:1.4rem}
p{margin:.6rem 0}
code{padding:.1rem .35rem;border-radius:6px;background:var(--wash);color:var(--ink);font:500 .88em var(--mono);overflow-wrap:anywhere}
.muted{color:var(--ink-dim);font-size:.93rem}
.error{padding:.6rem .8rem;border-radius:10px;background:var(--bad-soft);color:var(--bad)}
ul{padding-left:1.2rem}li{margin:.3rem 0}
.skip{position:absolute;left:.5rem;top:.5rem;z-index:1;padding:.5rem .8rem;border-radius:10px;background:var(--accent);color:var(--accent-ink)}
.skip:not(:focus){width:1px;height:1px;padding:0;overflow:hidden;clip-path:inset(50%)}
.bar{display:flex;flex-wrap:wrap;gap:.4rem 1.9rem;align-items:center;width:100%;max-width:77.5rem;margin:0 auto;padding:.7rem clamp(1rem,3vw,2.5rem)}
header{border-bottom:1px solid var(--line)}
header .bar{min-height:4.25rem}
header a{color:var(--ink-2);text-decoration:none}
header a:hover{color:var(--ink);text-decoration:underline}
.brand{display:inline-flex;gap:.7rem;align-items:center;color:var(--ink);font-size:1.25rem;font-weight:700;letter-spacing:-.01em}
header .brand:hover{text-decoration:none}
.brand svg{flex:none;width:2.1rem;height:2.1rem}
nav{display:flex;flex-wrap:wrap;gap:.3rem 1.6rem}
.in{margin-left:auto}
footer{margin-top:auto;border-top:1px dashed var(--line);color:var(--ink-dim);font-size:.9rem}
footer .bar{justify-content:center;gap:.3rem 1.4rem;padding-top:1.1rem;padding-bottom:1.1rem}
footer a{color:inherit}
main{width:100%;max-width:34rem;margin:0 auto;padding:clamp(1.8rem,5vw,3.5rem) clamp(1rem,4vw,1.5rem)}
main.text{max-width:46rem}
.card{margin:1rem 0;padding:1.25rem min(1.35rem,5vw);border:1px solid var(--line);border-radius:1rem;background:var(--surface-2)}
.card>:first-child,.card>form:first-child>label:first-of-type{margin-top:0}.card>:last-child{margin-bottom:0}
label,.label{display:block;margin:.95rem 0 .35rem;color:var(--ink);font-size:.94rem;font-weight:620}
fieldset{margin:.95rem 0 0;padding:0;border:0}
.label{margin-top:0;padding:0}
.opt{color:var(--ink-dim);font-weight:400}
input,select,textarea{display:block;width:100%;min-height:2.9rem;padding:.55rem .8rem;border:1px solid var(--line-strong);border-radius:10px;
background:var(--field);color:var(--ink);font:inherit}
textarea{min-height:6.5rem;resize:vertical}
.pick{display:flex;gap:.6rem;align-items:center;margin:.35rem 0;font-weight:400}
.pick input{flex:none;width:1.15rem;min-height:0;height:1.15rem;margin:0;accent-color:var(--accent)}
button,.button{display:inline-block;margin-top:1.1rem;padding:.8rem 1.3rem;border:1.5px solid transparent;border-radius:11px;
background:var(--accent);color:var(--accent-ink);font:650 1.04rem/1.3 var(--sans);text-align:center;text-decoration:none;cursor:pointer}
button:hover,.button:hover{background:var(--accent-hover);color:var(--accent-ink)}
.quiet{background:none;border-color:var(--ink-faint);color:var(--ink)}
.quiet:hover{background:var(--hover);color:var(--ink)}
.or{margin:.9rem 0 -.2rem;color:var(--ink-dim);font-size:.9rem;text-align:center}
details{margin-top:1.1rem}
summary{color:var(--ink);font-weight:620;cursor:pointer}
.front{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,27.5rem);gap:1.6rem clamp(2rem,6vw,5.6rem);align-items:center;
max-width:77.5rem;padding:clamp(2rem,5vw,4.5rem) clamp(1rem,3vw,2.5rem) clamp(2.5rem,5vw,5rem)}
.front>.card{grid-column:2;grid-row:1/span 2;margin:0;padding:clamp(1.25rem,4vw,1.9rem);border-radius:1.25rem;box-shadow:var(--shadow)}
.front>.card>h1,.front>.card>h2{font-size:1.8rem}
.front .card button,.front .card .button{width:100%}
.say{align-self:end}.more{align-self:start}
.say.alone{grid-row:1/span 2;align-self:center}
.say.top{align-self:start;padding-top:2rem}
.big{color:var(--ink);font-size:clamp(2.4rem,1.6rem + 5vw,4rem);font-weight:750;line-height:1;letter-spacing:-.035em;text-wrap:balance}
.big b{color:var(--accent);font-weight:inherit}
.ticks{margin:1.7rem 0 1.9rem;padding:0;list-style:none;font-size:1.18rem}
.ticks li{position:relative;margin:.8rem 0;padding-left:2rem}
.ticks li:before{content:"";position:absolute;left:.12rem;top:.4em;width:.94rem;height:.5rem;border:solid var(--accent);border-width:0 0 .16rem .16rem;transform:rotate(-45deg)}
dl{margin:1.4rem 0;display:grid;gap:.75rem}
dt{color:var(--ink);font-weight:680}
dd{margin:0}
.trap{position:absolute;left:-200vw;width:1px;height:1px;overflow:hidden}
@media (max-width:54rem){${ONE_COLUMN}}
@container (max-width:54rem){${ONE_COLUMN}}
@media (max-width:40rem){header nav{display:none}}
`;
/** The one style of these pages, as it is sent. */
export const CSS = SOURCE.replace(/\n/g, '');
/** The π mark, for a page and for the browser's tab. */
export const MARK =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" aria-hidden="true"><circle cx="32" cy="32" r="30" fill="#c9f25c"/><g fill="none" stroke="#17200a" stroke-width="5.6" stroke-linecap="round"><path d="M15 25.5c2.2-4.2 5.4-5.8 10.4-5.8H50"/><path d="M27.2 20.4c0 9.4-1.6 16.2-6.2 24.4"/><path d="M40.6 20.4v18.4c0 4.1 1.6 5.8 4.8 5.8"/></g></svg>';
