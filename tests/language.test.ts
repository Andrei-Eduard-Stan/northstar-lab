// Spec test 9: genuine PowerShell language behaviour in the interpreter.

import { describe, expect, test } from "bun:test";
import { parseScript, ParseError } from "../src/ps/parser";
import { PSHashtable, PSObject } from "../src/ps/values";
import { makeLab, ps, values } from "./support";

describe("expressions and operators", () => {
  const { session } = makeLab();
  const cases: [string, unknown][] = [
    ["1 + 2 * 3", 7],
    ["5 / 2", 2.5],
    ["7 % 3", 1],
    ['"abc" + 1', "abc1"],
    ['1 + "2"', 3],
    ['"-" * 3', "---"],
    ['"Finance" -eq "finance"', true],
    ['"Finance" -ceq "finance"', false],
    ['"Finance" -like "fin*"', true],
    ['"S-1-5-21" -match "^S-\\d"', true],
    ["3 -in 1,2,3", true],
    ["(1,2,3) -contains 4", false],
    ['-not $true', false],
    ['!(1 -gt 2)', true],
    ['$null -eq $null', true],
    ['"a,b,c" -split ","', ["a", "b", "c"]],
    ['("a","b","c") -join "-"', "a-b-c"],
    ['"Daniel Okafor" -replace "(\\w+) (\\w+)", "$2, $1"', "Okafor, Daniel"],
    ['"{0:N2} | {1,-5}|" -f 1234.5, "x"', "1,234.50 | x    |"],
    ["[int]'42' + 1", 43],
    ["[int]2.5", 2],
    ["[int]3.5", 4],
    ["[string]$null", ""],
    ["[bool]'false'", true],
    ["@(1,2,3).Count", 3],
    ["(1..5)[-1]", 5],
    ["'PowerShell'.Substring(0,5).ToUpper()", "POWER"],
    ["(1,2,3,4) -gt 2", [3, 4]],
    ["10 -band 6", 2],
    ['$x = $null; $x ?? "fallback"', "fallback"],
  ];
  for (const [code, expected] of cases) {
    test(code, () => {
      const out = values(session, code);
      const actual = Array.isArray(expected) ? out : out[0];
      expect(actual).toEqual(expected);
    });
  }
});

describe("variables, arrays and hashtables", () => {
  test("array building with +=", () => {
    const { session } = makeLab();
    expect(values(session, "$a = @(); foreach ($i in 1..3) { $a += $i * 2 }; $a")).toEqual([2, 4, 6]);
  });

  test("hashtable access and enumeration", () => {
    const { session } = makeLab();
    const out = values(session, '$h = @{ Finance = 34; HR = 18 }; $h.Finance; $h["HR"]; $h.Count; $h.ContainsKey("IT")');
    expect(out).toEqual([34, 18, 2, false]);
  });

  test("[pscustomobject] keeps property order", () => {
    const { session } = makeLab();
    const [obj] = values(session, "[pscustomobject]@{ Zeta = 1; Alpha = 2; Mid = 3 }");
    expect(obj).toBeInstanceOf(PSObject);
    expect((obj as PSObject).names()).toEqual(["Zeta", "Alpha", "Mid"]);
  });

  test("[ordered] hashtable", () => {
    const { session } = makeLab();
    const [h] = values(session, "[ordered]@{ b = 1; a = 2 }");
    expect(h).toBeInstanceOf(PSHashtable);
    expect((h as PSHashtable).keys()).toEqual(["b", "a"]);
  });

  test("string interpolation and subexpressions", () => {
    const { session } = makeLab();
    expect(values(session, '$n = "Ada"; "Hi $n, you have $(2 + 3) tickets"')).toEqual(["Hi Ada, you have 5 tickets"]);
    expect(values(session, "$n = 'Ada'; 'Hi $n'")).toEqual(["Hi $n"]);
  });

  test("dynamic scoping: functions see caller variables, assignments stay local", () => {
    const { session } = makeLab();
    expect(values(session, '$v = "outer"; function f { $v; $v = "inner"; $v }; f; $v')).toEqual(["outer", "inner", "outer"]);
  });

  test("script: scope modifier", () => {
    const { session } = makeLab();
    expect(values(session, "$count = 0; function bump { $script:count++ }; bump; bump; $count")).toEqual([2]);
  });
});

describe("pipelines", () => {
  test("Where / Sort / Select chain", () => {
    const { session } = makeLab();
    expect(values(session, "5,3,9,1 | Where-Object { $_ -gt 2 } | Sort-Object -Descending | Select-Object -First 2")).toEqual([9, 5]);
  });

  test("simplified Where-Object syntax", () => {
    const { session } = makeLab();
    const out = values(session, "[pscustomobject]@{N=1;On=$true},[pscustomobject]@{N=2;On=$false} | Where-Object On -eq $false | ForEach-Object N");
    expect(out).toEqual([2]);
  });

  test("ForEach-Object streams and runs in the caller's scope", () => {
    const { session } = makeLab();
    expect(values(session, "$total = 0; 1..4 | ForEach-Object { $total += $_ }; $total")).toEqual([10]);
  });

  test("Group-Object and Measure-Object", () => {
    const { session } = makeLab();
    const out = values(session, "'a','b','a' | Group-Object | Sort-Object Name | ForEach-Object { \"$($_.Name)=$($_.Count)\" }");
    expect(out).toEqual(["a=2", "b=1"]);
    const [m] = values(session, "1,2,3,4 | Measure-Object -Sum -Average");
    expect((m as PSObject).get("Sum")).toBe(10);
    expect((m as PSObject).get("Average")).toBe(2.5);
  });

  test("calculated properties", () => {
    const { session } = makeLab();
    const [o] = values(session, "[pscustomobject]@{First='Ada';Last='Lovelace'} | Select-Object @{Name='Full';Expression={ \"$($_.First) $($_.Last)\" }}");
    expect((o as PSObject).get("Full")).toBe("Ada Lovelace");
  });

  test("Select-Object -First stops upstream work", () => {
    const { session } = makeLab();
    const out = values(session, "$seen = 0; 1..1000 | ForEach-Object { $seen++; $_ } | Select-Object -First 3; $seen");
    expect(out.slice(0, 3)).toEqual([1, 2, 3]);
    expect(out[3]).toBe(3);
  });

  test("JSON round trip", () => {
    const { session } = makeLab();
    const out = values(session, "$o = [pscustomobject]@{ Name = 'Ada'; Groups = @('A','B') } | ConvertTo-Json -Compress; $o; ($o | ConvertFrom-Json).Groups.Count");
    expect(out).toEqual(['{"Name":"Ada","Groups":["A","B"]}', 2]);
  });
});

describe("functions and advanced functions", () => {
  test("param block with defaults, types and switches", () => {
    const { session } = makeLab();
    const out = values(session, "function Get-Greeting { param([string]$Name = 'world', [int]$Times = 1, [switch]$Loud) $text = \"hello $Name\" * $Times; if ($Loud) { $text.ToUpper() } else { $text } }; Get-Greeting; Get-Greeting -Name Ada -Loud");
    expect(out).toEqual(["hello world", "HELLO ADA"]);
  });

  test("mandatory parameters fail non-interactively", () => {
    const { session } = makeLab();
    const r = ps(session, "function Need { param([Parameter(Mandatory)][string]$Id) $Id }; Need");
    expect(r.errors.join(" ")).toContain("missing mandatory parameters: Id");
  });

  test("ValidateSet and ValidateRange", () => {
    const { session } = makeLab();
    expect(ps(session, "function T { param([ValidateSet('a','b')]$x) $x }; T -x c").errors.join(" ")).toContain("does not belong to the set");
    expect(ps(session, "function R { param([ValidateRange(1,5)][int]$n) $n }; R 9").errors.join(" ")).toContain("greater than the maximum allowed range of 5");
  });

  test("pipeline input with begin/process/end", () => {
    const { session } = makeLab();
    const out = values(session, "function Sum-It { param([Parameter(ValueFromPipeline)][int]$N) begin { $t = 0 } process { $t += $N } end { $t } }; 1..10 | Sum-It");
    expect(out).toEqual([55]);
  });

  test("SupportsShouldProcess honours -WhatIf", () => {
    const { session } = makeLab();
    const r = ps(session, "function Do-It { [CmdletBinding(SupportsShouldProcess)] param($Target) if ($PSCmdlet.ShouldProcess($Target, 'Change')) { 'changed' } }; Do-It x -WhatIf; Do-It y");
    expect(r.host).toEqual(['What if: Performing the operation "Change" on target "x".']);
    expect(r.out).toEqual(["changed"]);
  });

  test("return exits only the function", () => {
    const { session } = makeLab();
    expect(values(session, "function F { 1; return 2; 3 }; F; 4")).toEqual([1, 2, 4]);
  });

  test("recursion", () => {
    const { session } = makeLab();
    expect(values(session, "function Fact([int]$n) { if ($n -le 1) { 1 } else { $n * (Fact ($n - 1)) } }; Fact 10")).toEqual([3628800]);
  });
});

describe("control flow and errors", () => {
  test("loops, break and continue", () => {
    const { session } = makeLab();
    expect(values(session, "for ($i = 0; $i -lt 10; $i++) { if ($i -eq 2) { continue }; if ($i -eq 5) { break }; $i }")).toEqual([0, 1, 3, 4]);
    expect(values(session, "$n = 0; while ($n -lt 3) { $n++ }; $n; do { $n-- } until ($n -le 0); $n")).toEqual([3, 0]);
  });

  test("switch with wildcard and regex", () => {
    const { session } = makeLab();
    expect(values(session, "switch -Wildcard ('Finance-Share-RW') { '*-RW' { 'write' } '*-RO' { 'read' } }")).toEqual(["write"]);
    expect(values(session, "switch -Regex ('INC-001') { '^INC-(\\d+)$' { [int]$Matches[1] } }")).toEqual([1]);
  });

  test("try/catch/finally with typed catch and $_", () => {
    const { session } = makeLab();
    const out = values(session, "try { throw 'boom' } catch [System.Exception] { \"caught $($_.Exception.Message)\" } finally { 'cleanup' }");
    expect(out).toEqual(["caught boom", "cleanup"]);
  });

  test("non-terminating errors continue; -ErrorAction Stop makes them catchable", () => {
    const { session } = makeLab();
    const r = ps(session, "Write-Error 'first'; 'still running'");
    expect(r.out).toEqual(["still running"]);
    expect(values(session, "try { Write-Error 'x' -ErrorAction Stop; 'not reached' } catch { 'caught' }")).toEqual(["caught"]);
  });

  test("throw stops the rest of the command line", () => {
    const { session } = makeLab();
    const r = ps(session, "throw 'stop here'; 'after'");
    expect(r.out).toEqual([]);
    expect(r.errors[0]).toBe("Exception: stop here");
  });

  test("$Error records errors, newest first", () => {
    const { session } = makeLab();
    ps(session, "Write-Error 'one' -ErrorAction SilentlyContinue; Write-Error 'two' -ErrorAction SilentlyContinue");
    expect(values(session, "$Error[0].Exception.Message")).toEqual(["two"]);
  });

  test("method on null and fixed-size arrays give PowerShell's errors", () => {
    const { session } = makeLab();
    expect(ps(session, "$x = $null; $x.Trim()").errors[0]).toBe("InvalidOperation: You cannot call a method on a null-valued expression.");
    expect(ps(session, "$a = @(1); $a.Add(2)").errors[0]).toContain('Exception calling "Add"');
  });

  test("unknown commands report CommandNotFound", () => {
    const { session } = makeLab();
    expect(ps(session, "Get-Nothing").errors[0]).toStartWith("Get-Nothing: The term 'Get-Nothing' is not recognized");
  });
});

describe("parser", () => {
  test("reports incomplete input for multi-line entry", () => {
    expect(() => parseScript("if ($x) {")).toThrow(ParseError);
    try {
      parseScript("foreach ($u in $users) {");
    } catch (error) {
      expect((error as ParseError).incomplete).toBe(true);
    }
  });

  test("reports a positioned syntax error", () => {
    const { session } = makeLab();
    const r = ps(session, "$x = 1 +");
    expect(r.text).toContain("ParserError");
  });

  test("here-strings and comments", () => {
    const { session } = makeLab();
    const out = values(session, '<# block #>\n$name = "Ada" # trailing\n@"\nHello $name\nLine 2\n"@');
    expect(out).toEqual(["Hello Ada\nLine 2"]);
  });

  test("argument mode barewords and arrays", () => {
    const { session } = makeLab();
    expect(values(session, "Write-Output alpha,beta")).toEqual(["alpha", "beta"]);
    expect(ps(session, "Write-Output alpha beta").errors[0]).toContain("A positional parameter cannot be found that accepts argument 'beta'");
  });
});

describe("intrinsic members", () => {
  test("$null.Count is 0 and a single object's Count is 1, as in PowerShell 3+", () => {
    const { session } = makeLab();
    expect(ps(session, "$null.Count; (Get-ADUser -Identity pshah).Count; ([pscustomobject]@{ A = 1 }).Count; 'abc'.Length").out).toEqual(["0", "1", "1", "3"]);
  });
});
