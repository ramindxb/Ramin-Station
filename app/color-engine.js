// RGB in [0,1]. Linear-light D65 source primaries to Rec.709.
const matrices = {
  cine: [1.62694,-.540131,-.086809,-.178512,1.417932,-.23942,-.044437,-.195921,1.240358],
  sony: [1.877905,-.794159,-.083746,-.176803,1.35099,-.174187,-.026202,-.148423,1.174625],
  bt2020: [1.660491,-.587641,-.07285,-.12455,1.1329,-.00835,-.018151,-.100579,1.11873]
};
const clamp = x => Math.max(0,Math.min(1,x));
function decode(x, profile) {
  if (profile === 'apple') return x < 47.28711236 * .06641088 ** 2
    ? Math.sqrt(x/47.28711236)-.05641088 : 2 ** ((x-.69336945)/.08550479)-.00964052;
  if (profile === 'hlg') return x <= .5 ? x*x/3 : (Math.exp((x-.55991073)/.17883277)+.28466892)/12;
  // S-Log3: restore 10-bit legal codes after the YUV decoder's range expansion.
  const code = 64 + 876*x;
  return code < 171.210295 ? (code-95)*.01125/76.210295 : .19*10**((code-420)/261.5)-.01;
}
function isPhotoProfile(profile) {
  return ['photo','heic','raw'].includes(profile);
}
function photoProfile(path) {
  if (/\.hei[cf]$/i.test(path)) return 'heic';
  return /\.(png|jpe?g)$/i.test(path) ? 'photo' : 'raw';
}
function normalize(rgb, profile) {
  if (profile === '709' || isPhotoProfile(profile)) return rgb;
  const [r,g,b] = rgb.map(x=>decode(x,profile));
  const m = matrices[profile] || matrices.bt2020;
  const linear = [0,3,6].map(i=>m[i]*r+m[i+1]*g+m[i+2]*b);
  // Fixed scene-referred shoulder; a creative SDR rendering, not a vendor display LUT.
  const peak = Math.max(0,...linear);
  const exposure = profile === 'hlg' ? 3.6 : 1;
  const p = peak*exposure;
  const gain = p <= .5 ? exposure : (1-.5/(1+2*(p-.5)))/peak;
  return linear.map(v=>{
    const x = clamp(v*gain);
    return x < .018 ? 4.5*x : 1.099*x**.45-.099;
  });
}
function grade(profile,temp,tint,match,amount) {
  const gains = [1+temp/200+tint/400,1-tint/200,1-temp/200+tint/400];
  return rgb=>normalize(rgb,profile).map((v,i)=>{
    const x = v*gains[i];
    if (!match) return clamp(x);
    const [from,to] = match;
    const slope = Math.max(.6,Math.min(1.6,to.sd[i]/Math.max(.02,from.sd[i])));
    return clamp(x+amount*((x-from.mean[i])*slope+to.mean[i]-x));
  });
}
function makeCube(fn, profile) {
  const rows = [isPhotoProfile(profile) ? 'TITLE "Color DNA - sRGB"' : 'TITLE "Color DNA - Rec709"','LUT_3D_SIZE 33'];
  for(let b=0;b<=32;b++) for(let g=0;g<=32;g++) for(let r=0;r<=32;r++)
    rows.push(fn([r/32,g/32,b/32]).map(x=>x.toFixed(6)).join(' '));
  return rows.join('\n')+'\n';
}
if (typeof module !== 'undefined') module.exports={decode,normalize,grade,makeCube,photoProfile};
