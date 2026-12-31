import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import { renderWireSnapshots } from "../tools/ui/render_wire_snapshot.mjs";

const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),"..");
const fixture=path.join(root,"test/http_stream_runtime");
const temporary=fs.mkdtempSync(path.join(os.tmpdir(),"daikin-http-stream-runtime-"));
const commands=[];
const paths={ common:"main/http_common.cpp",status:"main/http_status.cpp",dwell:"main/state_dwell.cpp",
  chunks:"main/logic/chunk_sink.hpp",json:"main/logic/json.hpp",identity:"main/logic/values_identity.hpp",
  dwellLogic:"main/logic/state_dwell.hpp",heartbeat:"main/logic/heartbeat.hpp" };
const sources=Object.fromEntries(Object.entries(paths).map(([key,file])=>[key,fs.readFileSync(path.join(root,file),"utf8")]));
const fixtureSource=fs.readFileSync(path.join(fixture,"fixture.cpp"),"utf8");
const frozen=JSON.parse(fs.readFileSync(path.join(fixture,"legacy_handlers.json"),"utf8"));
assert.equal(frozen.base_commit,"e99da78f38901cfc1421cec7f74e44dbbb632486");
// Complete pre-streaming handler from c9835ea0fa1862615b7cceb71cf8a6e43c199547.
// Compile it in the full production unit so the independent memory/transport oracle rejects it.
const legacyScan=String.raw`static esp_err_t h_scan(httpd_req_t* req) {
    if (ota_download_active()) return network_tls_busy(req);
    WifiScanEntry e[20];
    int n = wifi_scan(e, 20);
    std::string j = "{\"networks\":[";
    for (int i = 0; i < n; i++) {
        if (i) j += ",";
        j += "{\"ssid\":";
        json_append_quoted(j, e[i].ssid);
        j += ",\"rssi\":";
        j += std::to_string(e[i].rssi);
        j += "}";
    }
    j += "]}";
    return http_send_json(req, j.c_str());
}`;
function functionText(source,name,templated=false) {
  const regex=templated?new RegExp(`template <typename JsonOut>\\s*\\nstatic void ${name}\\([^]*?\\n}`)
    :new RegExp(`(?:static )?(?:esp_err_t|logic::DwellReading) ${name}\\([^]*?\\n}`);
  const match=source.match(regex); assert.ok(match,`missing complete function ${name}`); return match[0];
}
const cxx=process.env.CXX||"c++";
const sanitizer=process.argv.includes("--sanitizer=undefined");
function execute(command,args,required=true) {
  commands.push([command,...args]);
  const result=spawnSync(command,args,{cwd:root,encoding:"utf8",timeout:60000,maxBuffer:8*1024*1024});
  if(required) assert.equal(result.status,0,`${command}: ${result.error||""}\n${result.stdout.split("\n").filter(line=>!line.startsWith("WIRE ")).join("\n")}${result.stderr}`);
  return result;
}
function copyHeaders(from,to) {
  fs.mkdirSync(to,{recursive:true});
  for(const entry of fs.readdirSync(from,{withFileTypes:true})) {
    if(entry.isDirectory()) copyHeaders(path.join(from,entry.name),path.join(to,entry.name));
    else if(entry.name.endsWith(".hpp")) fs.copyFileSync(path.join(from,entry.name),path.join(to,entry.name));
  }
}
function compile(tag,mutation) {
  assert.equal(fs.readFileSync(path.join(fixture,"fixture.cpp"),"utf8"),fixtureSource,"fixture changed after capture");
  const directory=path.join(temporary,tag),main=path.join(directory,"main");
  copyHeaders(path.join(root,"main"),main);
  const effective={...sources};
  if(mutation) {
    if(mutation.special==="legacy-history"||mutation.special==="legacy-diag") {
      const name=mutation.special==="legacy-history"?"h_history":"h_diag";
      effective.status=effective.status.replace(functionText(effective.status,name),mutation.special==="legacy-history"?frozen.history.replace("logic::TrendKind::CirculationState","static_cast<logic::TrendKind>(6)"):frozen.diag);
    } else if(mutation.special==="legacy-values") {
      effective.status=effective.status.replace(functionText(effective.status,"append_values_array",true),frozen.values)
        .replace(/append_values_array\(j, snapshot.x10a, snapshot.x10a_label_ambiguous,\s*snapshot.x10a_dwell\);/,
                 "append_values_array(j, snapshot.x10a, snapshot.x10a_label_ambiguous);");
      effective.dwell+="\nnamespace daik {\n"+frozen.dwell+"\n}\n";
    } else if(mutation.special==="legacy-scan") {
      effective.status=effective.status.replace(functionText(effective.status,"h_scan"),legacyScan);
    } else if(mutation.special==="scan-boundary") {
      const before=functionText(effective.status,"h_scan");
      const after=before.replace("return finish_bounded_stream(chunks,","auto append =")
        .replace(/\}\)\s*\? ESP_OK\s*:\s*ESP_FAIL;/,"};\n    append(chunks);\n    return chunks.finish() ? ESP_OK : ESP_FAIL;");
      assert.notEqual(before,after,"scan boundary mutation must bind production handler");
      assert.doesNotMatch(after,/finish_bounded_stream/);
      effective.status=effective.status.replace(before,after);
    } else {
      const before=mutation.before;
      const count=typeof before==="string"?effective[mutation.file].split(before).length-1:
        [...effective[mutation.file].matchAll(new RegExp(before.source,before.flags+"g"))].length;
      assert.equal(count,1,`${mutation.name}: mutation must bind unique production anchor`);
      effective[mutation.file]=effective[mutation.file].replace(before,mutation.after);
    }
  }
  for(const [key,file] of Object.entries(paths)) fs.writeFileSync(path.join(directory,file),effective[key]);
  const binary=path.join(directory,"fixture");
  execute(cxx,["-std=c++20","-O0","-g","-ffunction-sections","-fdata-sections","-Wall","-Wextra","-Wno-unused-parameter",
    ...(sanitizer?["-fsanitize=undefined","-fno-sanitize-recover=all"]:[]),
    ...(mutation?.special==="legacy-values"?["-DHTTP_STREAM_LEGACY_DWELL"]:[]),
    ...(mutation?.special==="legacy-history"?["-DHTTP_STREAM_LEGACY_HISTORY"]:[]),
    '-DCONFIG_DAIKIN_HOSTNAME="daikin-altherma-esp32"','-DCONFIG_IDF_TARGET="esp32s3"',
    '-DCONFIG_DAIKIN_MQTT_BASE_TOPIC="daikin-altherma-esp32"',`-I${path.join(fixture,"stubs")}`,`-I${main}`,
    `-DHTTP_COMMON_SOURCE=${JSON.stringify(path.join(directory,paths.common))}`,
    `-DHTTP_STATUS_SOURCE=${JSON.stringify(path.join(directory,paths.status))}`,
    `-DSTATE_DWELL_SOURCE=${JSON.stringify(path.join(directory,paths.dwell))}`,
    "-MMD","-MF",path.join(directory,"inputs.d"),path.join(fixture,"fixture.cpp"),
    ...(process.platform==="darwin"?["-Wl,-dead_strip"]:["-Wl,--gc-sections"]),"-o",binary]);
  return binary;
}
const mutations=[
  {name:"original-history-oom",special:"legacy-history",scenario:"allocation_failures"},
  {name:"original-redacted-diag-oom",special:"legacy-diag",scenario:"allocation_failures"},
  {name:"original-live-dwell-mismatch",special:"legacy-values",scenario:"dwell_state_and_identity"},
  {name:"postcommit-rethrow",file:"chunks",scenario:"allocation_failures",
    before:"if (!sink.emission_started()) throw;",after:"throw;"},
  {name:"lost-emission-attempt",file:"chunks",scenario:"first_send_failure_then_oom",
    before:"emission_started_ = true;",after:"/* mutation: do not latch attempted send */"},
  {name:"ignored-chunk-failure",file:"chunks",scenario:"chunk_failures",
    before:"failed_ = true;\n            return;",after:"buffer_.clear(); return;"},
  {name:"omitted-final-send",file:"chunks",scenario:"completed_oracles",
    before:"if (!failed_ && !emit_(std::string_view(), true)) failed_ = true;",after:"/* omitted final send */"},
  {name:"history-epoch-bypass",file:"status",scenario:"history_epoch_refusal",
    before:"if (history_snapshot_epoch != history_epoch())",after:"if (false)"},
  {name:"history-separately-rounded-clocks",file:"status",scenario:"restored_history_boot_raster",
    before:/logic::history_commit_unix_s\(unix_s, wall_ms, esp_timer_get_time\(\),\s*history_meta\.newest_commit_us, newest\)/,
    after:"((newest = unix_s - history_meta.newest_age_s), true)"},
  {name:"history-label-escape",file:"status",scenario:"completed_oracles",
    before:String.raw`json_append_quoted(j, lbl);
    j += ",\"dt\":";`,
    after:String.raw`j += "\""; j += lbl; j += "\"";
    j += ",\"dt\":";`},
  {name:"dwell-identity-bypass",file:"dwell",scenario:"dwell_state_and_identity",
    before:"!hp_values_identity_matches(identity, s_published_identity)",after:"false"},
  {name:"dwell-code-bypass",file:"dwellLogic",scenario:"dwell_state_and_identity",
    before:"slots[static_cast<size_t>(i)].code != code",after:"false"},
  {name:"omitted-dwell-staging",file:"status",scenario:"dwell_state_and_identity",
    before:/dwell_readings_snapshot\(snapshot.x10a.data\(\), snapshot.x10a.size\(\), x10a_identity,\s*snapshot.x10a_dwell.get\(\)\);/,
    after:"/* mutation: omit prepared dwell metadata */"},
  {name:"utf8-output-bypass",file:"json",scenario:"invalid_utf8_output",
    before:"if (u >= 0x80) {",after:"if (false) {"},
  {name:"original-growing-scan-body",special:"legacy-scan",scenario:"scan_completed_oracles"},
  {name:"scan-boundary-bypass",special:"scan-boundary",scenario:"scan_failure_boundaries"},
  {name:"omitted-config-unreadable",file:"status",scenario:"config_unreadable_status",
    before:'if (config_stored_blob_unreadable()) j += ",\\\"config_unreadable\\\":true";',
    after:"/* mutation: omit stored configuration warning */"},
  {name:"inverted-config-unreadable",file:"status",scenario:"config_unreadable_status",
    before:'if (config_stored_blob_unreadable()) j += ",\\\"config_unreadable\\\":true";',
    after:'if (!config_stored_blob_unreadable()) j += ",\\\"config_unreadable\\\":true";'},
  {name:"incorrect-status-schema-version",file:"status",scenario:"retired_sources_status_and_history",
    before:'ufield("{\\"status_schema_version\\":", 2);',after:'ufield("{\\"status_schema_version\\":", 1);'},
  {name:"truncated-history-source-falls-back",file:"status",scenario:"retired_sources_status_and_history",
    before:"source_err != ESP_ERR_NOT_FOUND && !modbus && !env3_source",
    after:"has_source && !modbus && !env3_source"},
];
try {
  const compiler=execute(cxx,["--version"]).stdout.trim();
  const baseline=execute(compile("production"),[]);
  const caseCount=Number(baseline.stdout.match(/^PASS total=(\d+)$/m)?.[1]);
  assert.equal(caseCount,21);
  assert.equal(caseCount,[...baseline.stdout.matchAll(/^PASS (?!total=)\S+$/gm)].length);
  const wires=[]; const decoder=new TextDecoder("utf-8",{fatal:true});
  const wifiCases=new Map([["wifi-station-stopped",false],["wifi-station-starting",true]]);
  const configCases=new Map([
    ["config-readable-plain",{unreadable:false,redact:false,absent:false}],
    ["config-readable-redacted",{unreadable:false,redact:true,absent:false}],
    ["config-unreadable-plain",{unreadable:true,redact:false,absent:false}],
    ["config-unreadable-redacted",{unreadable:true,redact:true,absent:false}],
    ["config-absent-plain",{unreadable:false,redact:false,absent:true}],
    ["config-absent-redacted",{unreadable:false,redact:true,absent:true}],
  ]);
  const retirementWires=new Set(["retired-status-plain","retired-status-redacted",
    "retired-room-history","invalid-mqtt-history","truncated-history-source",
    "retained-env3-history","retained-homehub-room-history"]);
  for(const line of baseline.stdout.trim().split("\n")) {
    if(!line.startsWith("WIRE ")) {console.log(line);continue;}
    const [,name,type,hex]=line.match(/^WIRE (\S+) (json|text) ([0-9a-f]*)$/)||[];
    assert.ok(type,`invalid wire record: ${line}`);
    const text=decoder.decode(Buffer.from(hex,"hex"));
    const doc=type==="json"?JSON.parse(text):null;
    if(name==="/status") {
      assert.equal(doc.version,"fixture-version"); assert.equal(doc.platform,"esp32s3");
      assert.equal(doc.wifi.running,true); assert.equal(doc.wifi.connected,true);
      assert.equal(doc.wifi.ssid,'Café "quoted"\\line\n'); assert.equal(doc.wifi.rssi,-42);
      assert.equal(doc.sys.stack_min_free_bytes.httpd,null);
      assert.equal(Object.hasOwn(doc.sys,"config_unreadable"),false);
      for(const removed of ["health","refrigerant_service","working_figure","diagnostics","gas_comparison"])
        assert.equal(Object.hasOwn(doc,removed),false,`/status must omit removed ${removed}`);
      console.log(`/status JSON payload size: ${Buffer.byteLength(text)} bytes`);
    }
    if(wifiCases.has(name)) {
      assert.equal(doc.wifi.running,wifiCases.get(name),name);
      assert.equal(doc.wifi.connected,false);
      assert.equal(doc.wifi.ssid,"ExampleNet");
      assert.equal(doc.wifi.rssi,null);
      wifiCases.delete(name);
    }
    if(configCases.has(name)) {
      const expected=configCases.get(name);
      assert.equal(doc.mqtt.configured,!expected.absent,name);
      assert.equal(doc.mqtt.broker,expected.absent?"":expected.redact?"<redacted>":"mqtts://recovery-broker.invalid:8883",name);
      assert.equal(doc.mqtt.connected,false,name);
      assert.equal(doc.mqtt.tls,false,name);
      assert.equal(Object.hasOwn(doc.sys,"config_unreadable"),expected.unreadable,name);
      if(expected.unreadable) assert.equal(doc.sys.config_unreadable,true,name);
      assert.equal(doc.wifi.ssid,expected.absent?"":expected.redact?"<redacted>":'Café "quoted"\\line\n',name);
      configCases.delete(name);
    }
    if(name==="/values") {
      assert.equal(doc.values.length,129); assert.equal(doc.values[0].value,"0");
      assert.equal(doc.values[0].dwell_s,5); assert.equal(doc.values[1].held,true);
      assert.equal(Object.hasOwn(doc.values[1],"held_unknown"),false);
      assert.equal(doc.values[2].held_unknown,true); assert.equal(Object.hasOwn(doc.values[2],"held"),false);
      assert.equal(doc.values[1].label,'Temp Café "quote"\\unit\n'); assert.equal(doc.values[1].unit,"°C");
      assert.equal(Object.hasOwn(doc,"modbus"),false);
    }
    if(name.startsWith("/history")) {
      assert.equal(doc.id,"leaving_water"); assert.equal(doc.source,"x10a"); assert.equal(doc.epoch,42);
      assert.equal(doc.dt,300); assert.equal(doc.v.length,288); assert.equal(doc.v[0],-100);
      assert.equal(doc.v[1],null); assert.deepEqual(doc.held[0],[1,1]);
      assert.equal(doc.held.length,144); assert.equal(doc.t0,2000000000-10-287*300); assert.equal(doc.b0,100);
      assert.deepEqual(doc.v,Array.from({length:288},(_,i)=>i%2?null:i-100));
      assert.deepEqual(doc.held,Array.from({length:144},(_,i)=>[i*2+1,1]));
    }
    if(name==="restored-history") {
      assert.equal(doc.boot_b0,-288);
      assert.equal(Object.hasOwn(doc,"b0"),false);
      assert.equal(doc.v.length,288);
      assert.equal(doc.t0,2000000099-287*300);
      assert.match(doc.boot_id,/^[0-9a-f]{16}$/);
    }
    if(name==="retired-status-plain"||name==="retired-status-redacted") {
      assert.equal(doc.status_schema_version,2);
      for(const field of ["heating_curve","weather_forecast","reference_temperature",
        "health","refrigerant_service","working_figure","diagnostics","gas_comparison"])
        assert.equal(Object.hasOwn(doc,field),false,field);
      assert.equal(Object.hasOwn(doc.history,"room_rows"),false);
      assert.equal(Object.hasOwn(doc.sys.stack_min_free_bytes,"weather"),false);
      assert.equal(doc.modbus.enabled,true);
      assert.equal(doc.modbus.connected,true);
      assert.equal(doc.modbus.host,name==="retired-status-plain"?"fixture-homehub.invalid":"<redacted>");
      assert.ok(doc.history.modbus_rows.some(row=>row.id==="room_temp"),"HomeHub retains its own room sensor");
      assert.equal(doc.env3.fresh,true);
      assert.deepEqual([doc.env3.temperature_c,doc.env3.humidity_pct,doc.env3.pressure_hpa],[8.5,71.25,1016.75]);
      assert.deepEqual(doc.history.env3_rows.map(row=>row.id),["env3_temperature","env3_humidity","env3_pressure"]);
    }
    if(name==="retired-room-history"||name==="invalid-mqtt-history"||name==="truncated-history-source")
      assert.deepEqual(doc,{ok:false,error:"unknown source"},name);
    if(name==="retained-env3-history"||name==="retained-homehub-room-history") {
      const env3=name==="retained-env3-history";
      assert.equal(doc.id,env3?"env3_temperature":"room_temp");
      assert.equal(doc.source,env3?"env3":"modbus");
      assert.equal(doc.epoch,42);
      assert.equal(doc.unit,"°C");
      assert.equal(doc.v.length,288);
      assert.equal(doc.v[0],-100);
      assert.equal(doc.v[1],null);
      assert.deepEqual(doc.held,[]);
    }
    retirementWires.delete(name);
    if(name==="invalid-ssid") assert.equal(doc.wifi.ssid,"bad"+"\uFFFD".repeat(5));
    if(name==="dwell-mismatch") assert.equal(Object.hasOwn(doc.values[0],"dwell_s"),false);
    if(name==="dwell-match") assert.equal(doc.values[0].dwell_s,5);
    if(name==="epoch-refusal") assert.deepEqual(doc,{ok:false,error:"history changed; retry"});
    if(name==="/diag") assert.match(text,/Fixture home network/);
    if(name==="/diag?redact=1") assert.doesNotMatch(text,/Fixture home network|192\.0\.2\.10/);
    if(name==="stable-values") {assert.equal(doc.values.at(-1).value,"0");assert.equal(doc.values.at(-1).dwell_s,5);}
    if(name==="modbus-values") {
      assert.equal(doc.values.length,129);assert.deepEqual(doc.modbus.map(row=>row.value),["U4",12.3,1,null]);
      assert.equal(doc.modbus[2].binary,true);assert.deepEqual(doc.modbus.map(row=>row.off),[22,40,4,40]);
      assert.deepEqual(doc.modbus.map(row=>row.space),["input","input","holding","input"]);
    }
    if(name==="framed-values") {assert.equal(doc.result.values.length,129);assert.equal(doc.result.values[0].dwell_s,5);}
    if(name==="framed-status-redacted") {
      assert.deepEqual(Object.keys(doc),["result"]);
      assert.equal(doc.result.sys.config_unreadable,true);
      assert.equal(doc.result.wifi.ssid,"<redacted>");
    }
    if(name==="scan-empty") assert.deepEqual(doc,{networks:[]});
    if(name==="scan-maximum-invalid") {
      assert.deepEqual(Object.keys(doc),["networks"]);
      assert.equal(doc.networks.length,20);
      for(const [i,row] of doc.networks.entries()) {
        assert.deepEqual(Object.keys(row),["ssid","rssi"]);
        assert.equal(Array.from(row.ssid).length,32);
        assert.ok(Array.from(row.ssid).every(character=>character.codePointAt(0)===0xfffd));
        assert.equal(row.rssi,i===0?-128:i===18?0:i===19?127:-i);
      }
    }
    if(name==="scan-unicode-escape") assert.deepEqual(doc,{networks:[{ssid:"Café \"quoted\"\\line\n",rssi:-42}]});
    wires.push({name,type,hex});
  }
  assert.equal(configCases.size,0,"all plain/redacted stored and absent configuration cases must run");
  assert.equal(wifiCases.size,0,"stopped and started stations without a connection must both run");
  assert.equal(retirementWires.size,0,"all retirement and retained-source wire oracles must run");
  const wireUiCount=renderWireSnapshots(wires);
  console.log(`WIRE->UI contract bridge: ${wireUiCount} C++ snapshot scenarios rendered through strict DOM`);
  const controls=[];
  if(!process.argv.includes("--no-mutations")) for(const mutation of mutations) {
    const result=execute(compile(mutation.name,mutation),[mutation.scenario],false);
    assert.equal(result.status,1,`${mutation.name}: compiling negative control must fail named oracle\n${result.stdout}${result.stderr}`);
    assert.match(result.stderr,new RegExp(`^FAIL ${mutation.scenario}:`,"m"));
    controls.push({name:mutation.name,oracle:mutation.scenario,stderr:result.stderr});
    console.log(`negative control ${mutation.name}: ${mutation.scenario}`);
  }
  let sanitizerControl=null;
  if(sanitizer) {
    const tripwire={name:"signed-overflow-tripwire",file:"status",scenario:"completed_oracles",
      before:"static esp_err_t h_values(httpd_req_t* req) {",
      after:"static esp_err_t h_values(httpd_req_t* req) {\nvolatile int maximum=2147483647;volatile int overflow=maximum+1;(void)overflow;"};
    const result=execute(compile(tripwire.name,tripwire),[tripwire.scenario],false);
    assert.notEqual(result.status,0,"UBSan tripwire did not terminate");assert.match(result.stderr,/runtime error: signed integer overflow/);
    sanitizerControl={exitCode:result.status,stderr:result.stderr};
    console.log("sanitizer control: signed-overflow tripwire terminated before completing values");
  }
  const hashes=Object.fromEntries(Object.entries(paths).map(([key,file])=>{
    assert.equal(fs.readFileSync(path.join(root,file),"utf8"),sources[key],`source changed during test: ${file}`);
    return [file,createHash("sha256").update(sources[key]).digest("hex")];
  }));
  assert.equal(fs.readFileSync(path.join(fixture,"fixture.cpp"),"utf8"),fixtureSource,"fixture changed during test");
  const dependencies=fs.readFileSync(path.join(temporary,"production/inputs.d"),"utf8").replace(/\\\n/g," ");
  const compiledInputs={};
  for(const file of dependencies.slice(dependencies.indexOf(":")+1).trim().split(/\s+/).filter(Boolean)) {
    const bytes=fs.readFileSync(file),hash=createHash("sha256").update(bytes).digest("hex");
    compiledInputs[file]=hash;
    if(file.startsWith(path.join(temporary,"production/main")+path.sep)) {
      const original=path.join(root,"main",path.relative(path.join(temporary,"production/main"),file));
      assert.equal(createHash("sha256").update(fs.readFileSync(original)).digest("hex"),hash,`included production file changed during tests: ${original}`);
      hashes[path.relative(root,original)]=hash;
    }
  }
  assert.ok(Object.hasOwn(hashes,"main/logic/mcp.hpp"),"MCP framing input must appear in compiler dependency hashes");
  for(const file of ["main/hp_poll.cpp","test/http_stream_runtime/legacy_handlers.json","test/test_http_stream_runtime.mjs"])
    hashes[file]=createHash("sha256").update(fs.readFileSync(path.join(root,file))).digest("hex");
  const record={compiler,sanitizer:sanitizer?"undefined-no-recover":"none",sanitizerControl,commands,hashes,compiledInputs,wires,controls,
    baseline:baseline.stdout.split("\n").filter(line=>!line.startsWith("WIRE ")).join("\n"),
    limits:["Complete unextracted http_common.cpp/http_status.cpp/state_dwell.cpp execute. Unrelated handlers are link-discarded.",
      "Snapshots and SDK transports use shaped adapters; every observed C++ new position and stream chunk/final failure is injected independently. Adapter transport allocations are excluded.",
      "Dwell producer and batch-reader execute; UART poll/cache provider is a controlled immutable-snapshot adapter.",
      "Production HTTP serialization and MCP framing helpers execute with controlled snapshot adapters.",
      "Source/header hashes bind local evidence. Hardware scheduling, target heap/stack and source truth are separate."]};
  if(process.env.HTTP_STREAM_RECORD) fs.writeFileSync(process.env.HTTP_STREAM_RECORD,JSON.stringify(record,null,2)+"\n");
  console.log(`production HTTP stream runtime: ${caseCount} cases, ${controls.length} compiling negative controls`);
} finally {fs.rmSync(temporary,{recursive:true,force:true});}
