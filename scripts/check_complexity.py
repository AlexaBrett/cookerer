#!/usr/bin/env python3
"""Check cyclomatic complexity across backend Python and frontend TypeScript files.

Usage:
    python scripts/check_complexity.py [--max-cc 15] [--backend-only | --frontend-only]

Exits with status 0 if every function/method in backend/app and frontend/src has
cyclomatic complexity <= max_cc, or status 1 otherwise.
"""
from __future__ import annotations

import argparse
import ast
import json
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent

TS_AUDIT_JS = r"""
const fs = require('fs');
const path = require('path');
const ts = require(path.join(process.argv[1], 'node_modules/typescript'));

const srcDir = path.join(process.argv[1], 'src');
const maxCc = Number(process.argv[2]);

function walk(dir) {
  let out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) out = out.concat(walk(p));
    else if (/\.(ts|tsx)$/.test(entry.name)) out.push(p);
  }
  return out;
}

function isFn(node) {
  return (
    ts.isFunctionDeclaration(node) ||
    ts.isFunctionExpression(node) ||
    ts.isArrowFunction(node) ||
    ts.isMethodDeclaration(node) ||
    ts.isGetAccessorDeclaration(node) ||
    ts.isSetAccessorDeclaration(node) ||
    ts.isConstructorDeclaration(node)
  );
}

function fnName(node) {
  if (node.name && ts.isIdentifier(node.name)) return node.name.text;
  if (node.parent && ts.isVariableDeclaration(node.parent) && ts.isIdentifier(node.parent.name)) {
    return node.parent.name.text;
  }
  if (node.parent && ts.isPropertyAssignment(node.parent) && ts.isIdentifier(node.parent.name)) {
    return node.parent.name.text;
  }
  return '<anonymous>';
}

function countCC(fnNode) {
  let cc = 1;
  function visit(node) {
    if (node !== fnNode && isFn(node)) return;
    switch (node.kind) {
      case ts.SyntaxKind.IfStatement:
      case ts.SyntaxKind.ConditionalExpression:
      case ts.SyntaxKind.ForStatement:
      case ts.SyntaxKind.ForInStatement:
      case ts.SyntaxKind.ForOfStatement:
      case ts.SyntaxKind.WhileStatement:
      case ts.SyntaxKind.DoStatement:
      case ts.SyntaxKind.CatchClause:
        cc += 1;
        break;
      case ts.SyntaxKind.CaseClause:
        cc += 1;
        break;
      case ts.SyntaxKind.BinaryExpression: {
        const op = node.operatorToken.kind;
        if (
          op === ts.SyntaxKind.AmpersandAmpersandToken ||
          op === ts.SyntaxKind.BarBarToken ||
          op === ts.SyntaxKind.QuestionQuestionToken ||
          op === ts.SyntaxKind.AmpersandAmpersandEqualsToken ||
          op === ts.SyntaxKind.BarBarEqualsToken ||
          op === ts.SyntaxKind.QuestionQuestionEqualsToken
        ) {
          cc += 1;
        }
        break;
      }
    }
    ts.forEachChild(node, visit);
  }
  if (fnNode.body) visit(fnNode.body);
  return cc;
}

const violations = [];
for (const file of walk(srcDir)) {
  const text = fs.readFileSync(file, 'utf8');
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const rel = path.relative(process.argv[3], file);
  function visit(node) {
    if (isFn(node)) {
      const cc = countCC(node);
      if (cc > maxCc) {
        const { line } = sf.getLineAndCharacterOfPosition(node.getStart(sf));
        violations.push({ file: rel, line: line + 1, name: fnName(node), cc });
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(sf);
}
process.stdout.write(JSON.stringify(violations));
"""


def _py_cc(func_node: ast.AST) -> int:
    cc = 1
    stack = list(ast.iter_child_nodes(func_node))
    while stack:
        node = stack.pop()
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)):
            continue
        if isinstance(node, (ast.If, ast.While, ast.For, ast.AsyncFor, ast.ExceptHandler, ast.IfExp)):
            cc += 1
        elif isinstance(node, ast.BoolOp):
            cc += max(0, len(node.values) - 1)
        elif isinstance(node, ast.comprehension):
            cc += 1 + len(node.ifs)
        elif isinstance(node, ast.match_case):
            is_wildcard = isinstance(node.pattern, ast.MatchAs) and node.pattern.pattern is None and node.guard is None
            if not is_wildcard:
                cc += 1
        stack.extend(ast.iter_child_nodes(node))
    return cc


def check_python(backend_dir: Path, max_cc: int) -> list[dict]:
    violations: list[dict] = []
    for path in sorted(backend_dir.rglob("*.py")):
        tree = ast.parse(path.read_text(encoding="utf-8"), filename=str(path))
        rel = str(path.relative_to(ROOT))
        for node in ast.walk(tree):
            if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
                cc = _py_cc(node)
                if cc > max_cc:
                    violations.append({"file": rel, "line": node.lineno, "name": node.name, "cc": cc})
    return violations


def check_typescript(frontend_dir: Path, max_cc: int) -> list[dict]:
    proc = subprocess.run(
        ["node", "-e", TS_AUDIT_JS, str(frontend_dir), str(max_cc), str(ROOT)],
        capture_output=True,
        text=True,
    )
    if proc.returncode != 0:
        detail = (proc.stderr or proc.stdout or f"node exited with status {proc.returncode}").strip()
        raise RuntimeError(f"TypeScript complexity check failed: {detail}")
    if not proc.stdout.strip():
        raise RuntimeError("TypeScript complexity check produced empty output.")
    return json.loads(proc.stdout)


def main() -> int:
    parser = argparse.ArgumentParser(description="Check cyclomatic complexity limits.")
    parser.add_argument("--max-cc", type=int, default=15, help="Maximum allowed cyclomatic complexity (default: 15)")
    group = parser.add_mutually_exclusive_group()
    group.add_argument("--backend-only", action="store_true")
    group.add_argument("--frontend-only", action="store_true")
    args = parser.parse_args()

    violations: list[dict] = []
    if not args.frontend_only:
        violations.extend(check_python(ROOT / "backend" / "app", args.max_cc))
    if not args.backend_only:
        violations.extend(check_typescript(ROOT / "frontend", args.max_cc))

    violations.sort(key=lambda v: (-v["cc"], v["file"], v["line"]))
    if not violations:
        print(f"OK: all checked functions have cyclomatic complexity <= {args.max_cc}.")
        return 0

    print(f"FAIL: {len(violations)} function(s) exceed cyclomatic complexity {args.max_cc}:")
    for v in violations:
        print(f"  CC={v['cc']:>2}  {v['file']}:{v['line']}  {v['name']}")
    return 1


if __name__ == "__main__":
    sys.exit(main())
