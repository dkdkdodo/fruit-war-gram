(function(){
"use strict";
const API="https://fruit-war-gram-api.kokcity48.workers.dev";let level=1,busy=false;
const $=id=>document.getElementById(id);
async function api(path,body={}){const init=window.Telegram?.WebApp?.initData||"";if(!init)throw new Error("Open the game inside Telegram.");const r=await fetch(API+path,{method:"POST",headers:{"Content-Type":"application/json","X-Telegram-Init-Data":init},body:JSON.stringify(body)});const d=await r.json();if(!r.ok||!d.ok)throw new Error(d.error||"Request failed.");return d;}
function cost(n){return (0.29*Math.pow(29.90/0.29,(n-1)/49)).toFixed(2)}
function hours(n){return +(4+(n-1)*46/49).toFixed(1)}
function image(n){return n>=50?"bank50.jpg":n>=40?"bank40.jpg":n>=30?"bank30.jpg":n>=20?"bank20.jpg":n>=10?"bank10.jpg":n>=2?"bank2.jpg":"bank1.jpg"}
function render(d){level=d.level;$('bankLevel').textContent='LEVEL '+level;$('bankUpgrade').textContent=level>=50?'MAX LEVEL':'UPGRADE · '+cost(level+1)+' GRAM';$('bankUpgrade').disabled=level>=50;$('bankScene').style.backgroundImage='url("./'+image(level)+'")';$('bankEarned').textContent=Math.floor(d.pendingCoins).toLocaleString('en-US');$('bankTime').textContent=d.full?'MAX':Math.floor(d.elapsedHours*60)+'m / '+hours(level)+'h';}
async function refresh(){render(await api('/api/bank/state'));}
function error(s){const e=$('bankError');e.textContent=s;e.style.display='block';}
window.openBank=async function(){showPage('bankPage');$('bankError').style.display='none';try{await refresh()}catch(e){error(e.message)}};
window.confirmBankUpgrade=function(){if(level>=50)return;$('bankConfirmText').textContent='Upgrade to Level '+(level+1)+' for '+cost(level+1)+' GRAM?';$('bankConfirm').style.display='flex'};
window.closeBankConfirm=function(){$('bankConfirm').style.display='none'};
window.upgradeBank=async function(){if(busy)return;busy=true;closeBankConfirm();try{const d=await api('/api/bank/upgrade',{expectedLevel:level});gameSave.tonBalance=Number(d.balanceTon)||0;updateGameUI();await refresh();error('BANK UPGRADED!')}catch(e){error(e.message)}finally{busy=false}};
window.claimBankCoins=async function(){if(busy)return;busy=true;try{const d=await api('/api/bank/claim');if(d.claimed<1){error('You need at least 1 coin to claim.');return}gameSave.coins=Number(d.coins)||0;saveGame();updateGameUI();await refresh();error(d.claimed.toLocaleString('en-US')+' COINS CLAIMED!')}catch(e){error(e.message)}finally{busy=false}};
})();