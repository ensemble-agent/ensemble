import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import rehypeKatex from 'rehype-katex';
import rehypeHighlight from 'rehype-highlight';

const { normalizeLatexDelimiters, KATEX_OPTIONS } = await import('../dist/shared/markdown-math.js');

/** Renders markdown through the same pipeline as src/components/MarkdownRenderer.tsx. */
function render(markdown) {
  return renderToStaticMarkup(
    createElement(
      ReactMarkdown,
      {
        remarkPlugins: [remarkGfm, remarkMath],
        rehypePlugins: [[rehypeKatex, KATEX_OPTIONS], rehypeHighlight],
      },
      normalizeLatexDelimiters(markdown)
    )
  );
}

const count = (html, needle) => html.split(needle).length - 1;
const inlineMath = (html) => count(html, 'class="katex"') - count(html, 'class="katex-display"');
const displayMath = (html) => count(html, 'class="katex-display"');

test('\\( \\) becomes inline math and \\[ \\] becomes display math', () => {
  assert.equal(normalizeLatexDelimiters('Energy \\(E = mc^2\\) here.'), 'Energy $E = mc^2$ here.');
  assert.equal(
    normalizeLatexDelimiters('Formula:\n\\[\n\\frac{x}{13} = \\frac{4}{9}\n\\]\nDone.'),
    'Formula:\n$$\n\\frac{x}{13} = \\frac{4}{9}\n$$\nDone.'
  );
});

test('renders the screenshot message: inline x plus a display fraction', () => {
  const html = render(
    'To solve for \\(x\\) in the equation:\n\\[\n\\frac{x}{13} = \\frac{4}{9}\n\\]\nMultiply both sides by 13.'
  );
  assert.equal(inlineMath(html), 1);
  assert.equal(displayMath(html), 1);
  assert.equal(count(html, 'katex-error'), 0);
  assert.equal(count(html, 'class="mfrac"'), 2);
  assert.match(html, /Multiply both sides by 13\./);
  assert.doesNotMatch(html, /\\\[|\\\]|\\\(/);
});

test('same-line \\[ \\] is split onto its own lines with surrounding text kept', () => {
  assert.equal(
    normalizeLatexDelimiters('Formula: \\[ a^2 + b^2 = c^2 \\] done.'),
    'Formula:\n$$\na^2 + b^2 = c^2\n$$\ndone.'
  );
  const html = render('Formula: \\[ a^2 + b^2 = c^2 \\] done.');
  assert.equal(displayMath(html), 1);
  assert.match(html, /<p>done\.<\/p>/);
});

test('$..$ and $$..$$ are rendered; a lone $$..$$ line becomes display math', () => {
  const inline = render('Inline $a_1 + b_1$ and more.');
  assert.equal(inlineMath(inline), 1);

  assert.equal(normalizeLatexDelimiters('Text\n$$\\sum_{i=1}^n i$$\nafter'), 'Text\n$$\n\\sum_{i=1}^n i\n$$\nafter');
  const display = render('Text\n$$\\sum_{i=1}^n i$$\nafter');
  assert.equal(displayMath(display), 1);

  const block = '$$\n\\begin{aligned}\na &= b \\\\\nc &= d\n\\end{aligned}\n$$';
  assert.equal(normalizeLatexDelimiters(block), block);
  assert.equal(displayMath(render(block)), 1);
});

test('multi-line display math keeps LaTeX row separators intact', () => {
  const md = '\\[\n\\begin{pmatrix}\na & b \\\\\nc & d\n\\end{pmatrix}\n\\]';
  assert.equal(normalizeLatexDelimiters(md), '$$\n\\begin{pmatrix}\na & b \\\\\nc & d\n\\end{pmatrix}\n$$');
  const html = render(md);
  assert.equal(displayMath(html), 1);
  assert.equal(count(html, 'katex-error'), 0);
});

test('fenced code blocks and inline code are left untouched', () => {
  const md = 'Use `\\(x\\)` and `$a$` or ``\\[y\\]``:\n```latex\n\\[ x \\]\n$y$ costs $5\n```\n~~~\n\\(z\\)\n~~~\nThen \\(z\\).';
  const out = normalizeLatexDelimiters(md);
  assert.equal(
    out,
    'Use `\\(x\\)` and `$a$` or ``\\[y\\]``:\n```latex\n\\[ x \\]\n$y$ costs $5\n```\n~~~\n\\(z\\)\n~~~\nThen $z$.'
  );
  const html = render(md);
  assert.match(html, /<code>\\\(x\\\)<\/code>/);
  assert.match(html, /<code>\$a\$<\/code>/);
  assert.match(html, /\\\[ x \\\]/);
  assert.equal(inlineMath(html), 1);
});

test('code fences nested in list items are left untouched', () => {
  const md = '- step\n  ```\n  echo "$HOME" \\(x\\)\n  ```';
  assert.equal(normalizeLatexDelimiters(md), md);
});

test('currency is not treated as math', () => {
  assert.equal(normalizeLatexDelimiters('It costs $5 and $10.'), 'It costs \\$5 and \\$10.');
  const html = render('It costs $5 and $10.');
  assert.equal(count(html, 'katex'), 0);
  assert.match(html, /It costs \$5 and \$10\./);

  const mixed = render('Pay $5 now; the formula $x^2$ is fine, and $3.50 later.');
  assert.equal(inlineMath(mixed), 1);
  assert.match(mixed, /Pay \$5 now/);
  assert.match(mixed, /and \$3\.50 later/);

  assert.equal(count(render('Between $1,000 and $2,000 per month'), 'katex'), 0);
  assert.equal(normalizeLatexDelimiters('Already escaped \\$5'), 'Already escaped \\$5');
});

test('display math inside list items and blockquotes stays in its container', () => {
  const list = render('1. First: \\[ x = \\frac{-b \\pm \\sqrt{b^2-4ac}}{2a} \\] then\n2. Second');
  assert.equal(count(list, '<ol>'), 1);
  assert.equal(count(list, '<li>'), 2);
  assert.match(list, /<li>First:[\s\S]*katex-display[\s\S]*then<\/li>/);

  const nested = render('- Item\n  \\[\n  a = b\n  \\]\n- next');
  assert.equal(count(nested, '<ul>'), 1);
  assert.equal(count(nested, '<li>'), 2);

  const quote = render('> Note \\[ e^{i\\pi} + 1 = 0 \\]');
  assert.match(quote, /<blockquote>[\s\S]*katex-display[\s\S]*<\/blockquote>/);
});

test('streaming: an unclosed delimiter never breaks earlier content and renders once closed', () => {
  const partial = 'Start \\(a\\).\n\\[\n\\frac{1}{';
  assert.doesNotThrow(() => render(partial));
  const partialHtml = render(partial);
  assert.match(partialHtml, /<p>Start /);
  assert.equal(inlineMath(partialHtml), 1);
  assert.doesNotMatch(partialHtml, /\\\[/);

  const done = render('Start \\(a\\).\n\\[\n\\frac{1}{2}\n\\]\nEnd.');
  assert.equal(displayMath(done), 1);
  assert.equal(count(done, 'katex-error'), 0);
  assert.match(done, /<p>End\.<\/p>/);

  // An unclosed inline delimiter stays readable text.
  const inlineOpen = render('Value \\(x^2 + ');
  assert.equal(count(inlineOpen, 'katex'), 0);
  const dollarOpen = render('Value $x^2 + ');
  assert.equal(count(dollarOpen, 'katex'), 0);
  assert.match(dollarOpen, /Value \$x/);

  // An unclosed `\[` followed by more paragraphs is not a stream tail: leave it alone.
  const stray = '\\[ not math\n\nNext paragraph $x$.';
  assert.equal(normalizeLatexDelimiters(stray), stray);
});

test('invalid LaTeX degrades to readable text instead of throwing', () => {
  const html = render('Broken \\(\\frac{1}{\\) and fine \\(y\\).');
  assert.equal(count(html, 'katex-error'), 1);
  assert.match(html, /\\frac\{1\}\{/);
  assert.equal(inlineMath(html), 1);
});

test('rendered KaTeX markup is styled by the bundled KaTeX stylesheet', () => {
  // rehype-katex and the `katex/dist/katex.min.css` import must resolve to the same
  // KaTeX version: 0.19 renamed sizing/base classes, so a mismatch leaves script-size
  // spans unstyled and nested fractions overlap.
  const html = render('$$\\frac{x}{\\frac{6}{13}}$$');
  const match = html.match(/class="((?:katex-)?sizing) reset-size/);
  assert.ok(match, 'expected a KaTeX sizing class in rendered HTML');
  const css = readFileSync(
    new URL('../node_modules/katex/dist/katex.min.css', import.meta.url),
    'utf8'
  );
  assert.ok(
    css.includes(`.katex .${match[1]}.reset-size6.size3`),
    `bundled CSS must style .${match[1]}`
  );
});

test('plain markdown without math is returned unchanged', () => {
  const md = '# Title\n\nSome *text* with [a link](https://example.com) and `code`.';
  assert.equal(normalizeLatexDelimiters(md), md);
});
