const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const source=fs.readFileSync('deploy/root-cockpit.mjs','utf8');
const payload=JSON.parse(fs.readFileSync('deploy/fc_payload.json'));
assert.deepEqual(JSON.parse(Buffer.from(source.match(/const FC_PAYLOAD_B64 = "([^"]+)"/)[1],'base64')),payload);
const matches=vm.runInNewContext('('+source.slice(source.indexOf('function navigationDefaultsMatch('),source.indexOf('function buildFcPayloadBuf('))+')');
assert.equal(matches(JSON.stringify(payload)),true);
assert.equal(matches(JSON.stringify({...payload,force_valhalla_speed_limits:false})),false);
assert.equal(matches(JSON.stringify({...payload,disable_charging_site_maps:false})),false);
assert.equal(matches('{'),null);
const targets=JSON.parse(source.split('const ALL_FSD_ITEMS = ')[1].split(';\n')[0].replace(/,\s*\]$/,']'));
const script=fs.readFileSync('deploy/scripts/apply_feature_norestart.sh','utf8');
const manual=Object.fromEntries([...script.matchAll(/^set_dv '(\w+)' (?:'([^']+)'|"([^"]+)")/gm)].map(m=>[m[1],m[2]||m[3]]));
assert.equal(manual.FEATURE_defaultCarAPIKeepAliveMins,'$KEEPALIVE_MINS');
manual.FEATURE_defaultCarAPIKeepAliveMins='10';
assert.deepEqual(Object.fromEntries(targets),manual);
const html=fs.readFileSync('deploy/index.html','utf8');
const read=vm.runInNewContext('('+html.slice(html.indexOf('function fsdReadback('),html.indexOf('function updateOverviewFsdDesc('))+')');
assert.equal(read(manual).tone,'ok');
assert.equal(read({...manual,GUI_fsdControlEnabled:'N/A'}).tone,'');
const keys=['FEATURE_fullSelfDriving','GUI_fsdControlEnabled','FEATURE_euFsdAllowRegionOverride','FEATURE_euFsdAllowedCountryCodes'];
for(let mask=0;mask<16;mask++){
  const values={...manual};
  keys.forEach((k,i)=>{if(mask & (1<<i))values[k]=i===3?'USA':'false'});
  assert.equal(read(values).label,mask===0?'已下发':mask===15?'未下发':'部分下发');
  for(const key of keys)assert.equal(read({...values,[key]:'N/A'}).label,'待核实');
}
assert.equal(read({...manual,GUI_fsdControlEnabled:'1'}).label,'已下发');
assert.equal(read({...manual,GUI_fsdControlEnabled:'invalid'}).label,'待核实');
for(const country of ['[CHN]','[ CHN ]','["CHN"]',['CHN']])
  assert.equal(read({...manual,FEATURE_euFsdAllowedCountryCodes:country}).label,'已下发');
assert.equal(read({...manual,FEATURE_euFsdAllowedCountryCodes:'[USA]'}).label,'部分下发');
assert.equal(read({...manual,FEATURE_euFsdAllowedCountryCodes:'[]'}).label,'待核实');
assert.equal(read({}).tone,'');
console.log('PASS navigation defaults, embedded payload, '+targets.length+' manual targets and FSD readback');
