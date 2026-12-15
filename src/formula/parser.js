// 递归下降语法分析：生成 AST
import { SyntaxErrorXL } from './tokenizer.js';

const PRECEDENCE = {
  '=': 1, '<>': 1, '<': 1, '>': 1, '<=': 1, '>=': 1,
  '&': 2,
  '+': 3, '-': 3,
  '*': 4, '/': 4,
  '^': 5,
};

export function parse(tokens) {
  let pos = 0;

  const peek = () => tokens[pos];
  const next = () => tokens[pos++];
  const expect = (type, what) => {
    const t = peek();
    if (!t || t.type !== type) throw new SyntaxErrorXL(`缺少${what}`);
    return next();
  };

  function parseExpression(minPrec = 0) {
    let left = parseUnary();
    for (;;) {
      const t = peek();
      if (!t || t.type !== 'op' || t.value === '%') break;
      const prec = PRECEDENCE[t.value];
      if (prec === undefined || prec < minPrec) break;
      next();
      const rightAssoc = t.value === '^';
      const right = parseExpression(rightAssoc ? prec : prec + 1);
      left = { type: 'bin', op: t.value, left, right };
    }
    return left;
  }

  function parseUnary() {
    const t = peek();
    if (t && t.type === 'op' && (t.value === '-' || t.value === '+')) {
      next();
      return { type: 'unary', op: t.value, operand: parseUnary() };
    }
    let node = parsePrimary();
    while (peek()?.type === 'op' && peek().value === '%') {
      next();
      node = { type: 'percent', operand: node };
    }
    return node;
  }

  function parsePrimary() {
    const t = peek();
    if (!t) throw new SyntaxErrorXL('公式不完整');

    if (t.type === 'num' || t.type === 'str' || t.type === 'bool' || t.type === 'err') {
      next();
      return { type: t.type, value: t.value };
    }

    if (t.type === 'ref') {
      next();
      if (t.row2 !== null) {
        return {
          type: 'range',
          sheet: t.sheet,
          r1: Math.min(t.row, t.row2),
          c1: Math.min(t.col, t.col2),
          r2: Math.max(t.row, t.row2),
          c2: Math.max(t.col, t.col2),
        };
      }
      return { type: 'ref', sheet: t.sheet, row: t.row, col: t.col };
    }

    if (t.type === 'ident') {
      next();
      if (peek()?.type === 'lparen') {
        next();
        const args = [];
        if (peek()?.type !== 'rparen') {
          for (;;) {
            if (peek()?.type === 'comma') {
              args.push({ type: 'blank' });
            } else {
              args.push(parseExpression(0));
            }
            if (peek()?.type === 'comma') {
              next();
              if (peek()?.type === 'rparen') {
                args.push({ type: 'blank' });
                break;
              }
              continue;
            }
            break;
          }
        }
        expect('rparen', '右括号');
        return { type: 'func', name: t.value, args };
      }
      return { type: 'name', name: t.value };
    }

    if (t.type === 'lparen') {
      next();
      const inner = parseExpression(0);
      expect('rparen', '右括号');
      return inner;
    }

    throw new SyntaxErrorXL(`意外的符号：${t.value ?? t.type}`);
  }

  if (tokens.length === 0) throw new SyntaxErrorXL('公式为空');
  const ast = parseExpression(0);
  if (pos < tokens.length) throw new SyntaxErrorXL('公式末尾有多余内容');
  return ast;
}
