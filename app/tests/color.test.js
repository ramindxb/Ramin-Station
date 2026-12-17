const test = require('node:test');
const assert = require('node:assert/strict');
const {decode,normalize,makeCube,grade} = require('../color-engine');

test('S-Log3 legal levels, Apple Log and HLG anchors',()=>{
  assert.equal(decode((95-64)/876,'cine'),0);
  assert.ok(Math.abs(decode((420-64)/876,'sony')-.18)<1e-6);
  assert.ok(Math.abs(decode(.48827,'apple')-.18)<.001);
  assert.ok(Math.abs(decode(1,'hlg')-1)<1e-6);
});
test('neutral ramps remain neutral and monotone for all profiles',()=>{
  for(const profile of ['cine','sony','apple','hlg','709']){
    let last=0;
    for(let i=0;i<=1023;i++){
      const x=i/1023;
      const [r,g,b]=normalize([x,x,x],profile);
      assert.ok(Math.abs(r-g)+Math.abs(b-g)<.0001);
      assert.ok(r>=last && r<=1);
      last=r;
    }
  }
});
test('Rec.709 identity LUT is 33 cubed with red fastest',()=>{
  const lines=makeCube(grade('709',0,0)).trim().split('\n').slice(2);
  assert.equal(lines.length,33**3);
  assert.equal(lines[32],'1.000000 0.000000 0.000000');
  assert.equal(lines.at(-1),'1.000000 1.000000 1.000000');
});
test('photo profile preserves sRGB and labels exported LUTs',()=>{
  const fn = grade('photo',0,0);
  assert.deepEqual(fn([.2,.4,.7]),[.2,.4,.7]);
  assert.ok(makeCube(fn,'photo').startsWith('TITLE "Color DNA - sRGB"'));
});
test('HEIC and RAW inputs use decoded photo colors, not a Log transform',()=>{
  const {photoProfile}=require('../color-engine');
  for(const [name,profile] of [['IMG.HEIC','heic'],['x.heif','heic'],['a.raw','raw'],['sony.ARW','raw'],['iphone.DNG','raw'],['img.jpg','photo']]){
    assert.equal(photoProfile(name),profile);
    assert.deepEqual(grade(profile,0,0)([.25,.4,.5]),[.25,.4,.5]);
  }
});
