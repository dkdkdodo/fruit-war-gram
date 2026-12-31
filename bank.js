(function(){
"use strict";
const API="https://fruit-war-gram-api.kokcity48.workers.dev";
let level=1,busy=false,selectedMilestone=null,freePending=0,freeElapsedSeconds=0,freeTimerRefreshing=false;
const MILESTONES=[1,2,10,20,30,40,50];
const $=id=>document.getElementById(id);
if(typeof window.registerGameAssets==="function")window.registerGameAssets("bank1.jpg","bank2.jpg","bank10.jpg","bank20.jpg","bank30.jpg","bank40.jpg","bank50.jpg");
async function api(path,body={}){const init=window.Telegram?.WebApp?.initData||"";if(!init)throw new Error("Open the game inside Telegram.");const r=await fetch(API+path,{method:"POST",headers:{"Content-Type":"application/json","X-Telegram-Init-Data":init},body:JSON.stringify(body)});const d=await r.json();if(!r.ok||!d.ok)throw new Error(d.error||"Request failed.");return d;}
function cost(n){return (0.29*Math.pow(29.90/0.29,(n-1)/48)).toFixed(2)}
function hours(n){return +(4+(n-1)*46/49).toFixed(2)}
function rate(n){return 200+(n-1)*7800/49}
function image(n){return n>=50?"bank50.jpg":n>=40?"bank40.jpg":n>=30?"bank30.jpg":n>=20?"bank20.jpg":n>=10?"bank10.jpg":n>=2?"bank2.jpg":"bank1.jpg"}
function fmt(n){return Math.floor(n).toLocaleString("en-US")}
function renderMilestones(){
 const rail=$("bankMilestones");if(!rail)return;
 rail.innerHTML="";
 MILESTONES.forEach(n=>{
  const button=document.createElement("button");
  button.type="button";button.className="bank-milestone";
  button.dataset.level=String(n);
  button.setAttribute("aria-label","View Bank Level "+n+" details");
  const img=document.createElement("img");img.src="./"+image(n);img.alt="Bank Level "+n;img.loading="lazy";
  const label=document.createElement("span");label.textContent="LV "+n;
  const status=document.createElement("small");status.className="bank-milestone-status";status.textContent=level>=n?"UNLOCKED":"LOCKED";
  button.append(img,label,status);
  button.addEventListener("click",()=>selectMilestone(n));
  rail.appendChild(button);
 });
 updateMilestoneStates();
}
function updateMilestoneStates(){
 const rail=$("bankMilestones");if(!rail)return;
 rail.querySelectorAll(".bank-milestone").forEach(button=>{
  const n=Number(button.dataset.level);
  button.classList.toggle("reached",level>=n);
  button.classList.toggle("chosen",selectedMilestone===n);
  const status=button.querySelector(".bank-milestone-status");
  if(status)status.textContent=level>=n?"UNLOCKED":"LOCKED";
  button.setAttribute("aria-pressed",String(selectedMilestone===n));
 });
}
function selectMilestone(n){
 const detail=$("bankMilestoneDetail");if(!detail)return;
 selectedMilestone=n;
 const hourly=rate(n),storage=hours(n),maxCoins=Math.floor(hourly*storage);
 const costText=n===1?"STARTER BANK":cost(n-1)+" GRAM";
 detail.innerHTML=
  '<button type="button" class="bank-detail-close" aria-label="Close details" onclick="closeBankMilestone()">×</button>'+
  '<div class="bank-detail-kicker">BANK UPGRADE DETAILS</div>'+
  '<h3>BANK LEVEL '+n+'</h3>'+
  '<div class="bank-detail-grid">'+
   '<div><small>MINING RATE / HOUR</small><strong>'+fmt(hourly)+'</strong><em>COINS</em></div>'+
   '<div><small>MINING RATE / SECOND</small><strong>'+(hourly/3600).toFixed(4)+'</strong><em>COINS</em></div>'+
   '<div><small>MAX STORAGE TIME</small><strong>'+storage.toFixed(2)+'</strong><em>HOURS</em></div>'+
   '<div><small>MAX STORED COINS</small><strong>'+fmt(maxCoins)+'</strong><em>COINS</em></div>'+
  '</div>'+
  '<div class="bank-detail-cost"><small>FINAL UPGRADE COST TO REACH LEVEL '+n+'</small><strong>'+costText+'</strong></div>'+
  '<p class="bank-detail-note">'+(level>=n?"UNLOCKED ON YOUR BANK":"UPCOMING BANK MILESTONE")+'</p>';
 detail.classList.remove("visible");
 requestAnimationFrame(()=>detail.classList.add("visible"));
 detail.setAttribute("aria-hidden","false");
 updateMilestoneStates();
}
function updateFreeBonus(){
 const amount=$("bankFreeEarned");
 if(amount)amount.textContent=fmt(freePending);
 const left=$("bankFreeAmount");if(left)left.style.setProperty("--bank-free-progress",(Math.min(150,freePending)/150*180)+"deg");
 const progress=$("bankFreeProgressFill");if(progress)progress.style.width=(Math.min(150,freePending)/150*100)+"%";
 const label=$("bankFreeProgressLabel");if(label)label.textContent=fmt(freePending)+" / 150 COINS";
}
function render(d){
 level=d.level;
 $("bankLevel").textContent="LEVEL "+level;
 $("bankUpgrade").textContent=level>=50?"MAX LEVEL":"UPGRADE · "+cost(level)+" GRAM";
 $("bankUpgrade").disabled=level>=50;
 $("bankScene").style.backgroundImage='url("./'+image(level)+'")';
 $("bankEarned").textContent=fmt(rate(level));
 $("bankTime").textContent=fmt(Math.floor(rate(level)*hours(level)));
 freePending=Math.max(0,Number(d.freePendingCoins)||0);
 freeElapsedSeconds=Math.max(0,Number(d.freeElapsedSeconds)||0);
 updateFreeBonus();
 renderMilestones();
 if(selectedMilestone!==null)selectMilestone(selectedMilestone);
}
async function refresh(){render(await api("/api/bank/state"));}
let bankToastTimer=null;
let bankFloatStyleReady=false;
function showClaimFloat(amount){
 const scene=$("bankScene");
 if(!scene||amount<1)return;
 if(!bankFloatStyleReady){
  const style=document.createElement("style");
  style.id="bankClaimFloatStyle";
  style.textContent="@keyframes bankClaimFloatUp{0%{transform:translate(-50%,0) scale(.8);opacity:0}12%{opacity:1;transform:translate(-50%,-8px) scale(1.08)}75%{opacity:1}100%{transform:translate(-50%,-105px) scale(1);opacity:0}}.bank-claim-float{position:absolute;z-index:25;left:50%;bottom:18%;pointer-events:none;color:#b9f4ff;font-size:clamp(22px,6vw,30px);font-weight:1000;letter-spacing:.5px;text-shadow:0 0 5px #fff,0 0 13px #36baff,0 2px 5px #00172c;white-space:nowrap;animation:bankClaimFloatUp 1s cubic-bezier(.2,.7,.25,1) forwards}";
  document.head.appendChild(style);
  bankFloatStyleReady=true;
 }
 const float=document.createElement("div");
 float.className="bank-claim-float";
 float.textContent="+"+fmt(amount);
 scene.appendChild(float);
 setTimeout(()=>float.remove(),1050);
}
function error(s){const e=$("bankError");if(!e)return;clearTimeout(bankToastTimer);e.textContent=String(s||"Something went wrong.");e.classList.remove("bank-toast-visible");e.style.display="none";void e.offsetWidth;e.style.display="block";e.classList.add("bank-toast-visible");bankToastTimer=setTimeout(()=>{e.classList.remove("bank-toast-visible");e.style.display="none";},2800);}
window.openBank=async function(){showPage("bankPage");$("bankError").style.display="none";selectedMilestone=null;const detail=$("bankMilestoneDetail");if(detail){detail.classList.remove("visible");detail.setAttribute("aria-hidden","true");detail.innerHTML="";}try{await refresh()}catch(e){error(e.message)}};
window.confirmBankUpgrade=function(){if(level>=50)return;$("bankConfirmText").textContent="Upgrade to Level "+(level+1)+" for "+cost(level)+" GRAM?";$("bankConfirm").style.display="flex"};
window.closeBankConfirm=function(){$("bankConfirm").style.display="none"};
window.upgradeBank=async function(){if(busy)return;busy=true;closeBankConfirm();try{const d=await api("/api/bank/upgrade",{expectedLevel:level});gameSave.tonBalance=Number(d.balanceTon)||0;updateGameUI();await refresh();error("BANK UPGRADED!")}catch(e){error(e.message)}finally{busy=false}};
window.claimBankCoins=async function(){
 if(busy)return;
 busy=true;
 const button=$("bankClaim");
 const originalText=button?button.textContent:"CLAIM";
 if(button){button.disabled=true;button.textContent="CLAIMING...";}
 try{
  const d=await api("/api/bank/claim");
  const claimed=Math.max(0,Math.floor(Number(d.claimed)||0));
  if(claimed<1){
   await refresh();
   error("No coins are ready to claim yet.");
   return;
  }
  const cloudCoins=Number(d.coins);
  gameSave.coins=Number.isFinite(cloudCoins)
   ?Math.max(0,cloudCoins)
   :Math.max(0,Number(gameSave.coins)||0)+claimed;
  saveGame();
  updateGameUI();
  if(window.FWGCloudSave&&typeof window.FWGCloudSave.sync==="function"){
   try{await window.FWGCloudSave.sync();}
   catch(syncError){console.warn("[FWG Bank] Cloud sync will retry automatically.",syncError);}
  }
  showClaimFloat(claimed);
  await refresh();
  error(fmt(claimed)+" COINS CLAIMED!");
 }catch(e){
  error(e&&e.message?e.message:"Claim failed. Please try again.");
 }finally{
  busy=false;
  if(button){button.disabled=false;button.textContent=originalText;}
 }
};
window.closeBankMilestone=function(){
 const detail=$("bankMilestoneDetail");if(!detail)return;
 detail.classList.remove("visible");detail.setAttribute("aria-hidden","true");
 selectedMilestone=null;updateMilestoneStates();
};
window.selectBankMilestone=selectMilestone;
setInterval(()=>{
 if(freePending>=150)return;
 freeElapsedSeconds++;
 const next=Math.min(150,Math.floor(freeElapsedSeconds/72));
 if(next!==freePending){freePending=next;updateFreeBonus();}
 if(freeElapsedSeconds>=10800&&!freeTimerRefreshing&&$("bankPage")&&$("bankPage").style.display!=="none"){
  freeTimerRefreshing=true;refresh().catch(e=>error(e.message)).finally(()=>freeTimerRefreshing=false);
 }
},1000);
})();