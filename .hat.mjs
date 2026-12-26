import * as pw from "@playwright/test";
const b=await pw.chromium.launch();
for (const [name,latitude,longitude] of [["Hatboro",40.1743,-75.1068],["Norristown",40.1215,-75.3399],["Harrisburg",40.2732,-76.8867]]) {
const c=await b.newContext({viewport:{width:390,height:844},hasTouch:true,isMobile:true,geolocation:{latitude,longitude},permissions:["geolocation"]});
const p=await c.newPage(); const t=Date.now(); await p.goto("https://opengravel.henning.rodeo/?ui=next");
const card=p.getByTestId("start-ride"); try{await card.waitFor({timeout:60000}); const first=Date.now()-t; await p.getByTestId("next-checking").waitFor({state:"detached",timeout:60000}); console.log(name,"first ride",first,"all",Date.now()-t, (await p.getByTestId("next-ride-lead").innerText()).replace(/\n/g," | "));}catch(e){console.log(name,"none",Date.now()-t)}
await p.screenshot({path:`${process.argv[2]}/hat-${name}.png`}); await c.close(); }
await b.close();
