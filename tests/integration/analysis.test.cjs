const { test } = require('node:test')
const assert = require('node:assert/strict')
const { analyze, languageFor } = require('../../packages/analysis/dist/index.js')
for (const [path, src] of Object.entries({
  'Cart.java':
    'class Cart { int cost(){return amount();} int amount(){return 2;} int amount(int n){return n;} }',
  'Cart.kt': 'class Cart {\n fun String.cost() = amount()\n fun amount() = 2\n}\n',
  'cart.js': '// 说明\r\nexport const cost = () => cart.amount()',
  'cart.ts': 'type Value = number; function cost():Value { return amount(); }',
  'cart.py': '# 示例\r\n@measure\r\ndef cost():\r\n    return order.amount()\r\n',
})) {
  test(path + ' 识别定义、字节范围和调用候选', async () => {
    const { symbols, status } = await analyze(languageFor(path), src)
    assert.equal(status, 'parsed')
    const fn = symbols.find((s) => s.name === 'cost')
    assert.ok(fn && fn.kind !== 'call')
    assert.match(Buffer.from(src).subarray(fn.startByte, fn.endByte).toString(), /cost/)
    assert.ok(symbols.some((s) => s.kind === 'call' && s.name === 'amount' && s.owner.endsWith('cost')))
    if (path === 'Cart.java')
      assert.equal(symbols.filter((s) => s.kind === 'method' && s.name === 'amount').length, 2)
    if (path === 'cart.py') assert.equal(fn.line, 3)
    if (path === 'cart.js') assert.equal(fn.line, 2)
  })
}
test('损坏语法降级为不完整解析', async () =>
  assert.equal((await analyze('typescript', 'function f( {')).status, 'partial'))
