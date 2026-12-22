"""Compile package CALC/DSN formula definitions into a safe JSON IR.

The 431 package evaluates raw EXPRESS bodies with ``ResultCalcFromScript`` and
dispatches a small set of high-byte IDs in ``GetCalcFormSidPid``.  This module
does not execute either native function at runtime.  It parses only the
package's restricted expression language and records the package dispatcher
branch for the special IDs so the JavaScript VM can reproduce the result.

All coordinates are relative to the reference package resolved by
``reference_paths``.  Unsupported syntax fails closed instead of guessing.
"""
from __future__ import annotations

import re
from dataclasses import dataclass


class FormulaSyntaxError(ValueError):
    """A formula cannot be represented by the bounded CALC VM."""


@dataclass(frozen=True)
class Token:
    kind: str
    value: str
    pos: int


_TOKEN_RE = re.compile(
    r"\s*(?:("
    r"0[xX][0-9A-Fa-f]+|"
    r"(?:\d+\.\d*|\.\d+|\d+)|"
    r"<<|>>|<=|>=|==|!=|&&|\|\||"
    r"[A-Za-z_][A-Za-z0-9_]*|"
    r"[()+\-*/%&|^~!<>=,.:;]"
    r"))"
)

_BINARY_PRECEDENCE = {
    "||": 1,
    "&&": 2,
    "|": 3,
    "^": 4,
    "&": 5,
    "==": 6,
    "!=": 6,
    "<": 7,
    "<=": 7,
    ">": 7,
    ">=": 7,
    "<<": 8,
    ">>": 8,
    "+": 9,
    "-": 9,
    "*": 10,
    "/": 10,
    "%": 10,
}

_FUNCTIONS = {"ASCII", "HEX", "string", "INT"}
_VARIABLE_RE = re.compile(r"^[xX]([1-9A-N])?$")


def _tokenize(text: str) -> list[Token]:
    if not isinstance(text, str):
        raise FormulaSyntaxError("formula-not-string")
    if len(text) > 4096:
        raise FormulaSyntaxError("formula-too-long")
    out: list[Token] = []
    pos = 0
    while pos < len(text):
        match = _TOKEN_RE.match(text, pos)
        if not match:
            tail = text[pos:].strip()
            if not tail:
                break
            raise FormulaSyntaxError(f"unexpected-character-{tail[0]!r}")
        raw = match.group(1)
        kind = "number" if raw[0].isdigit() or raw.startswith(".") else (
            "ident" if raw[0].isalpha() or raw[0] == "_" else "punct"
        )
        out.append(Token(kind, raw, pos))
        pos = match.end()
    out.append(Token("eof", "", len(text)))
    return out


def _variable_index(name: str) -> int:
    match = _VARIABLE_RE.fullmatch(name)
    if not match:
        raise FormulaSyntaxError(f"unknown-variable-{name}")
    suffix = match.group(1)
    if not suffix:
        return 0
    if suffix.isdigit():
        return int(suffix) - 1
    return 9 + (ord(suffix.upper()) - ord("A"))


class _Parser:
    def __init__(self, text: str):
        self.tokens = _tokenize(text)
        self.index = 0
        self.nodes = 0

    def peek(self) -> Token:
        return self.tokens[self.index]

    def take(self, value: str | None = None, kind: str | None = None) -> Token:
        token = self.peek()
        if value is not None and token.value != value:
            raise FormulaSyntaxError(f"expected-{value!r}-at-{token.pos}")
        if kind is not None and token.kind != kind:
            raise FormulaSyntaxError(f"expected-{kind}-at-{token.pos}")
        self.index += 1
        return token

    def accept(self, value: str) -> bool:
        if self.peek().value == value:
            self.index += 1
            return True
        return False

    def node(self, value: dict) -> dict:
        self.nodes += 1
        if self.nodes > 2048:
            raise FormulaSyntaxError("formula-node-limit")
        return value

    def parse(self) -> dict:
        stmt = self.parse_statement()
        while self.accept(";"):
            pass
        if self.peek().kind != "eof":
            token = self.peek()
            raise FormulaSyntaxError(f"trailing-token-{token.value!r}-at-{token.pos}")
        return stmt

    def parse_statement(self) -> dict:
        token = self.peek()
        if token.kind == "ident" and token.value == "if":
            return self.parse_if()
        if token.kind == "ident" and token.value == "switch":
            return self.parse_switch()
        target = self.take(kind="ident")
        if target.value not in {"y", "Y"}:
            raise FormulaSyntaxError(f"unsupported-assignment-target-{target.value}")
        self.take("=")
        expr = self.parse_expr()
        return self.node({"t": "assign", "expr": expr})

    def parse_if(self) -> dict:
        self.take("if")
        self.take("(")
        cond = self.parse_expr()
        self.take(")")
        then = self.parse_statement()
        while self.accept(";"):
            pass
        other = None
        if self.peek().kind == "ident" and self.peek().value == "else":
            self.take("else")
            other = self.parse_statement()
        return self.node({"t": "if", "cond": cond, "then": then, "else": other})

    def parse_switch(self) -> dict:
        self.take("switch")
        self.take("(")
        selector = self.parse_expr()
        self.take(")")
        cases: list[dict] = []
        default = None
        while self.peek().kind != "eof" and self.peek().value != ")":
            if self.peek().kind == "ident" and self.peek().value == "default":
                self.take("default")
                self.take(":")
                default = self.parse_statement()
            else:
                label = self.parse_expr()
                self.take(":")
                body = self.parse_statement()
                cases.append({"value": label, "body": body})
            while self.accept(";"):
                pass
        return self.node({
            "t": "switch",
            "expr": selector,
            "cases": cases,
            "default": default,
        })

    def parse_expr(self, min_prec: int = 1) -> dict:
        left = self.parse_unary()
        while True:
            op = self.peek().value
            prec = _BINARY_PRECEDENCE.get(op)
            if prec is None or prec < min_prec:
                break
            self.take()
            right = self.parse_expr(prec + 1)
            left = self.node({"t": "binary", "op": op, "left": left, "right": right})
        return left

    def parse_unary(self) -> dict:
        if self.peek().value in {"!", "~", "-", "+"}:
            op = self.take().value
            return self.node({"t": "unary", "op": op, "expr": self.parse_unary()})
        return self.parse_postfix()

    def parse_postfix(self) -> dict:
        node = self.parse_primary()
        while self.accept("."):
            part = self.take(kind="ident").value
            match = re.fullmatch(r"bit([0-7])", part, re.I)
            if not match:
                raise FormulaSyntaxError(f"unsupported-member-{part}")
            node = self.node({"t": "bit", "bit": int(match.group(1)), "expr": node})
        return node

    def parse_call_args(self) -> list[dict]:
        self.take("(")
        args: list[dict] = []
        if not self.accept(")"):
            while True:
                args.append(self.parse_expr())
                if self.accept(")"):
                    break
                self.take(",")
        return args

    def parse_primary(self) -> dict:
        token = self.peek()
        if token.kind == "number":
            self.take()
            try:
                value = float(int(token.value, 16)) if token.value.lower().startswith("0x") else float(token.value)
            except ValueError as exc:
                raise FormulaSyntaxError(f"bad-number-{token.value}") from exc
            if value != value or abs(value) == float("inf"):
                raise FormulaSyntaxError("non-finite-number")
            return self.node({"t": "number", "value": value})
        if token.value == "(":
            # EXPRESS also uses the callable cast form ``(HEX)(x1,x2)``.
            if (self.index + 3 < len(self.tokens)
                    and self.tokens[self.index + 1].kind == "ident"
                    and self.tokens[self.index + 1].value in _FUNCTIONS
                    and self.tokens[self.index + 2].value == ")"
                    and self.tokens[self.index + 3].value == "("):
                self.take("(")
                name = self.take(kind="ident").value
                self.take(")")
                return self.node({"t": "call", "fn": name, "args": self.parse_call_args()})
            self.take("(")
            inner = self.parse_expr()
            self.take(")")
            return inner
        if token.kind == "ident":
            self.take()
            name = token.value
            if name in _FUNCTIONS:
                return self.node({"t": "call", "fn": name, "args": self.parse_call_args()})
            return self.node({"t": "variable", "index": _variable_index(name), "name": name})
        raise FormulaSyntaxError(f"unexpected-token-{token.value!r}-at-{token.pos}")


def compile_expression(text: str) -> dict:
    """Compile one EXPRESS/CALC source body without evaluating it."""
    try:
        parser = _Parser(text)
        ast = parser.parse()
        return {
            "ok": True,
            "kind": "CALC_EXPRESSION",
            "reason": None,
            "vm": {
                "engine": "porsche-calc",
                "mode": "expression",
                "ast": ast,
                "nodeCount": parser.nodes,
                "sourceLength": len(text),
            },
        }
    except FormulaSyntaxError as exc:
        return {
            "ok": False,
            "kind": "CALC_EXPRESSION",
            "reason": str(exc),
            "vm": None,
        }


_SPEC_7F_HANDLER_VA = (
    0x2B7AE, 0x2B7C0, 0x2B7F4, 0x2B7FA, 0x2B80E, 0x2B814, 0x2B81A, 0x2B820,
    0x2B826, 0x2B82C, 0x2B844, 0x2B850, 0x2B856, 0x2B866, 0x2B87A, 0x2B880,
    0x2B894, 0x2B8AA, 0x2B8BC, 0x2B8C4, 0x2B8DC, 0x2B8E8, 0x2B8F4, 0x2B900,
    0x2B90C, 0x2B918, 0x2B960, 0x2B978,
)


def special_formula(formula_id: int) -> dict | None:
    """Return the exact SYSP special branch for a high-byte formula ID."""
    fid = int(formula_id) & 0xFFFFFFFF
    if 0x7F000001 <= fid <= 0x7F00001C:
        index = fid - 0x7F000001
        return {
            "ok": True,
            "kind": "CALC_SYSP_7F",
            "reason": None,
            "codecSupported": True,
            "sourceUsed": False,
            "vm": {
                "engine": "porsche-calc",
                "mode": "sysp-spe-dsn",
                "index": index,
                "functionVa": "0x2B74C",
                "dispatchVa": "0x2B5A4",
                "jumpTableVa": "0x2B776",
                "handlerVa": f"0x{_SPEC_7F_HANDLER_VA[index]:X}",
            },
        }
    if fid == 0x8F000001:
        return {
            "ok": True,
            "kind": "CALC_SYSP_8F",
            "reason": None,
            "codecSupported": True,
            "sourceUsed": False,
            "vm": {
                "engine": "porsche-calc",
                "mode": "sysp-1a87-extract4",
                "formulaId": "0x8F000001",
                "functionVa": "0x2BAF8",
                "dispatchVa": "0x2B5A4",
            },
        }
    if fid == 0x8F000002:
        return {
            "ok": True,
            "kind": "CALC_SYSP_8F",
            "reason": None,
            "codecSupported": True,
            "sourceUsed": False,
            "vm": {
                "engine": "porsche-calc",
                "mode": "sysp-1a87-hsa-sondermodell",
                "formulaId": "0x8F000002",
                "functionVa": "0x2BAF8",
                "dispatchVa": "0x2B5A4",
                "hsaByteIndex": 19,
                "hsaMask": 8,
                "commandHex": "03022123",
                "commandRdataVa": "0x5721B",
                "commandFunction": "PorscheSendCommandByIDEX",
                "commandImplSo": "libPORSCHE_COMM.so:0x13240",
                "commandResultByteIndex": 3,
                "commandResultRetainedValue": 24,
                "runtimeDependency": {
                    "id": "03022123",
                    "required": True,
                    "reason": "package calls live PorscheSendCommandByIDEX during DSN formula evaluation",
                },
            },
        }
    if fid == 0xFF010001:
        return {
            "ok": True,
            "kind": "CALC_SYSP_FF",
            "reason": None,
            "codecSupported": True,
            "sourceUsed": False,
            "vm": {
                "engine": "porsche-calc",
                "mode": "sysp-payload-md5",
                "dispatchVa": "0x2B4B0",
                "branchVa": "0x2B602",
                "md5Function": "GetSpeDsn",
                "md5FunctionVa": "0xF3BAC",
                "md5ImplSo": "libPORSCHE_READWRITE.so",
                "md5ImplVa": "0x1058BC",
                "suffixHex": "5f4675636b557361",
                "suffixRdataVa": "0x21ADCA",
                "hash": "MD5",
                "hexCase": "upper",
            },
        }
    if fid == 0xFF010002:
        return {
            "ok": True,
            "kind": "CALC_SYSP_FF",
            "reason": None,
            "codecSupported": True,
            "sourceUsed": False,
            "vm": {
                "engine": "porsche-calc",
                "mode": "sysp-raw3",
                "dispatchVa": "0x2B4B0",
                "branchVa": "0x2B656",
            },
        }
    return None


if __name__ == "__main__":
    import json
    import sys

    if sys.argv[1:] == ["--self-test"]:
        accepted = [
            "y=ASCII(x1,x2,x3,x4);",
            "y=HEX(x1,x2);",
            "y=x1*256*256+x2*256+x3;",
            "y=(HEX)(x1,x2);",
            "y=x.bit6",
            "if(x1<0x80) y=x*1.35-54.4;else y=x*1.35-400;",
            "switch(x1.bit0) 0:y=x2*256+x3;1:y=x2*256+x3+65536;",
        ]
        rejected = [
            "",
            "y=eval(x);",
            "y=__import__('os');",
            "y=(x1+x2;",
            "switch(x1.bit0) 0:y=1;2",
        ]
        for source in accepted:
            compiled = compile_expression(source)
            if not compiled.get("ok"):
                raise SystemExit(f"CALC_FORMULA_COMPILER_FAIL accept {source!r}: {compiled}")
        for source in rejected:
            if compile_expression(source).get("ok"):
                raise SystemExit(f"CALC_FORMULA_COMPILER_FAIL reject {source!r}")
        if special_formula(0x8F000003) is not None:
            raise SystemExit("CALC_FORMULA_COMPILER_FAIL unknown special accepted")
        print(f"CALC_FORMULA_COMPILER_PASS accepted={len(accepted)} rejected={len(rejected)}")
        raise SystemExit(0)
    if len(sys.argv) != 2:
        raise SystemExit("usage: calc_formula_vm.py '<formula source>'")
    print(json.dumps(compile_expression(sys.argv[1]), ensure_ascii=False))
