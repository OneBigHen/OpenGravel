import * as pw from "@playwright/test";
const [,,out,scheme="dark",w="390",h="844",base="http://127.0.0.1:3251"]=process.argv;
const b=await pw.chromium.launch();
const c=await b.newContext({viewport:{width:+w,height:+h},deviceScaleFactor:2,hasTouch:true,isMobile:true,geolocation:{latitude:40.1385,longitude:-75.4385},permissions:["geolocation"],colorScheme:scheme});
const p=await c.newPage(); p.on("request",r=>{if(r.method()==="POST")console.log(Date.now()%1e6,"->",r.url().slice(-40),(r.postData()||"").slice(0,0))});p.on("requestfinished",async r=>{if(r.method()==="POST"){const x=await r.response();console.log(Date.now()%1e6,"<-",r.url().slice(-40),x.status(),x.status()>=400?(await x.text()).slice(0,300):"")}});p.on("pageerror",e=>console.log("ERR",e.message));p.on("response",r=>{if(r.status()>=400)console.log(r.status(),r.url().slice(0,120))});
const shot=n=>p.screenshot({path:`${out}/${n}-${scheme}-${w}.png`});
await p.goto(base+"/explore?ui=next"); await p.waitForTimeout(6000); await shot("0-library");
const links=await p.$$eval('a[href*="/explore/"]',a=>a.map(x=>[x.getAttribute("href"),x.textContent.slice(0,90)]));
console.log(JSON.stringify(links.slice(0,12)));
const pick=process.env.RIDE||links.at(-1)[0];
await p.goto(base+pick); await p.waitForTimeout(6000); await shot("1-page");
if(await p.getByTestId("approach-open").count()){
 await p.getByTestId("approach-open").click(); await p.waitForTimeout(3500); await shot("2-ways");
 await p.getByTestId("approach-twisty").click({timeout:5000}); await p.waitForTimeout(2500); await shot("3-there");
 await p.getByTestId("way-back-open").click(); await p.waitForTimeout(3500); await shot("4-back");
 await p.getByTestId("way-back-fastest").click({timeout:60000}); await p.waitForTimeout(3000); await shot("5-day");
}else console.log("no approach");
await b.close();
