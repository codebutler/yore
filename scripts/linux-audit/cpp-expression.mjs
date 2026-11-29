// Evaluate the numeric expression subset accepted by the syscall audit's
// miniature preprocessor without compiling or executing source text.
import ts from "typescript-api";

/** @param {ts.Expression} expression @returns {number | boolean} */
function evaluate(expression) {
  if (ts.isNumericLiteral(expression)) return Number(expression.text);
  if (ts.isParenthesizedExpression(expression)) return evaluate(expression.expression);
  if (ts.isPrefixUnaryExpression(expression)) {
    const operand = evaluate(expression.operand);
    switch (expression.operator) {
      case ts.SyntaxKind.PlusToken:
        return Number(operand);
      case ts.SyntaxKind.MinusToken:
        return -Number(operand);
      case ts.SyntaxKind.ExclamationToken:
        return !operand;
    }
  }
  if (ts.isBinaryExpression(expression)) {
    const left = evaluate(expression.left);
    // Validate both operands, including unreachable branches: the previous
    // Function constructor rejected malformed source before executing it.
    const right = evaluate(expression.right);
    switch (expression.operatorToken.kind) {
      case ts.SyntaxKind.AmpersandAmpersandToken:
        return left && right;
      case ts.SyntaxKind.BarBarToken:
        return left || right;
      case ts.SyntaxKind.PlusToken:
        return Number(left) + Number(right);
      case ts.SyntaxKind.MinusToken:
        return Number(left) - Number(right);
      case ts.SyntaxKind.AsteriskToken:
        return Number(left) * Number(right);
      case ts.SyntaxKind.AsteriskAsteriskToken:
        return Number(left) ** Number(right);
      case ts.SyntaxKind.AmpersandToken:
        return Number(left) & Number(right);
      case ts.SyntaxKind.BarToken:
        return Number(left) | Number(right);
      case ts.SyntaxKind.LessThanLessThanToken:
        return Number(left) << Number(right);
      case ts.SyntaxKind.GreaterThanGreaterThanToken:
        return Number(left) >> Number(right);
      case ts.SyntaxKind.GreaterThanGreaterThanGreaterThanToken:
        return Number(left) >>> Number(right);
      case ts.SyntaxKind.EqualsEqualsToken:
        return Number(left) === Number(right);
      case ts.SyntaxKind.ExclamationEqualsToken:
        return Number(left) !== Number(right);
      case ts.SyntaxKind.EqualsEqualsEqualsToken:
        return left === right;
      case ts.SyntaxKind.ExclamationEqualsEqualsToken:
        return left !== right;
      case ts.SyntaxKind.LessThanToken:
        return Number(left) < Number(right);
      case ts.SyntaxKind.LessThanEqualsToken:
        return Number(left) <= Number(right);
      case ts.SyntaxKind.GreaterThanToken:
        return Number(left) > Number(right);
      case ts.SyntaxKind.GreaterThanEqualsToken:
        return Number(left) >= Number(right);
    }
  }
  throw new Error("Unsupported preprocessor expression");
}

/** @param {string} source */
export function evaluateCppExpression(source) {
  if (!/^[\d\s()&|!=<>+\-*]*$/.test(source)) throw new Error("Unsupported preprocessor expression");
  // Parentheses make every supported input an expression statement.
  const file = ts.createSourceFile("cpp-expression.ts", `(${source})`, ts.ScriptTarget.Latest);
  // TypeScript's parser exposes syntax diagnostics on source files, although
  // its public SourceFile declaration omits that internal collection.
  if (
    !("parseDiagnostics" in file) ||
    !Array.isArray(file.parseDiagnostics) ||
    file.parseDiagnostics.length
  )
    throw new Error("Invalid preprocessor expression");
  const statement = file.statements.at(0);
  if (!statement || !ts.isExpressionStatement(statement) || file.statements.length !== 1)
    throw new Error("Invalid preprocessor expression");
  return Boolean(evaluate(statement.expression));
}
