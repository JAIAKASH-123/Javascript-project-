'use strict';
const API_URL = 'https://api.dictionaryapi.dev/api/v2/entries/en/';
const CACHE_TTL = 7 * 24 * 60 * 60 * 1000;
const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
const store = {
  get(key, fallback) { try { const value = JSON.parse(localStorage.getItem(`wordbook:${key}`)); return value ?? fallback; } catch { return fallback; } },
  set(key, value) { try { localStorage.setItem(`wordbook:${key}`, JSON.stringify(value)); return true; } catch { toast('Storage is full or unavailable.'); return false; } }
};
let words = [];
let saved = store.get('saved', []);
let cache = store.get('cache', {});
let recent = store.get('recent', []);
let activeTab = 'search';
let currentEntry = null;
let requestNumber = 0;
let selectedSuggestion = -1;
let suggestionTimer = null;
let revisionCard = null;
let quizState = null;
let toastTimer = null;

function toast(message) {
  const node = $('#toast'); node.textContent = message; node.classList.add('show');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => node.classList.remove('show'), 2400);
}
function escapeHTML(value) {
  return String(value ?? '').replace(/[&<>"']/g, char => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
}
function todayISO() { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`; }
function addDays(days) { const d = new Date(); d.setDate(d.getDate()+days); return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`; }
function shuffle(items) { const a = [...items]; for(let i=a.length-1;i>0;i--){const j=Math.floor(Math.random()*(i+1));[a[i],a[j]]=[a[j],a[i]];} return a; }
function updateSavedCount(){ $('#savedCount').textContent = saved.length; }
function setTab(name) {
  activeTab = name;
  ['search','book','revise','quiz'].forEach(tab => {
    $(`#${tab}Panel`).hidden = tab !== name;
    $(`[data-tab="${tab}"]`).classList.toggle('active', tab === name);
  });
  if(name==='book') renderBook();
  if(name==='revise') renderRevision();
  if(name==='quiz') startQuiz();
}
function normaliseResponse(payload) {
  if(!Array.isArray(payload) || !payload.length) throw new Error('empty-response');
  const phonetics = payload.flatMap(item => item.phonetics || []);
  const groups = {};
  const synonyms = new Set(), antonyms = new Set();
  payload.forEach(item => (item.meanings || []).forEach(meaning => {
    const part = meaning.partOfSpeech || 'Other';
    (groups[part] ||= []);
    (meaning.definitions || []).forEach(def => {
      if(def.definition) groups[part].push({definition:def.definition, example:def.example || ''});
      (def.synonyms || []).forEach(word => synonyms.add(word));
      (def.antonyms || []).forEach(word => antonyms.add(word));
    });
    (meaning.synonyms || []).forEach(word => synonyms.add(word));
    (meaning.antonyms || []).forEach(word => antonyms.add(word));
  }));
  return {
    word: payload[0].word || '', phonetic: payload.find(x=>x.phonetic)?.phonetic || phonetics.find(x=>x.text)?.text || '',
    audio: phonetics.find(x=>x.audio)?.audio || '', groups,
    synonyms:[...synonyms].slice(0,15), antonyms:[...antonyms].slice(0,15)
  };
}
async function lookupWord(input) {
  const word = input.trim().toLowerCase();
  if(!word) return {error:'Please enter a word to search.'};
  if(!/^[a-z]+(?:[-'][a-z]+)*$/.test(word)) return {error:'Please search for one English word using letters, apostrophes or hyphens.'};
  const cached = cache[word];
  if(cached && Date.now()-cached.savedAt<CACHE_TTL) return {...cached.entry, offline:true};
  try {
    const response = await fetch(API_URL+encodeURIComponent(word), {headers:{Accept:'application/json'}});
    if(response.status===404) return {error:`No entry found for “${word}”. Check the spelling and try again.`, notFound:true};
    if(response.status===429) return cached?.entry || {error:'The dictionary service is busy. Please wait a moment and try again.'};
    if(!response.ok) throw new Error(`HTTP ${response.status}`);
    const entry = normaliseResponse(await response.json());
    cache[word] = {entry, savedAt:Date.now()}; store.set('cache',cache);
    return entry;
  } catch(error) {
    if(cached?.entry) return {...cached.entry, offline:true};
    return {error:'Could not connect to the dictionary. Try again online, or open a previously saved/cached word.'};
  }
}
function renderWord(entry) {
  currentEntry = entry;
  const savedItem = saved.find(item=>item.word===entry.word);
  const groups = Object.entries(entry.groups);
  const meaningHTML = groups.length ? groups.map(([part,defs])=>`
    <section class="meaning-group"><h3>${escapeHTML(part)}</h3><ol>${defs.slice(0,8).map(def=>`<li>${escapeHTML(def.definition)}${def.example?`<span class="example">“${escapeHTML(def.example)}”</span>`:''}</li>`).join('')}</ol></section>`).join('') : '<p class="muted">No definitions were supplied for this entry.</p>';
  const chips = (label,items) => items.length ? `<section class="meaning-group"><h3>${label}</h3><div class="chip-list">${items.map(item=>`<button class="chip" data-lookup="${escapeHTML(item)}" type="button">${escapeHTML(item)}</button>`).join('')}</div></section>` : '';
  $('#searchView').innerHTML = `
    <article class="result-card">
      <div class="word-title-row"><h2 class="word-title">${escapeHTML(entry.word)}</h2>${entry.audio?'<button id="playAudio" class="secondary" type="button">🔊 Listen</button>':'<span class="muted">Audio unavailable</span>'}</div>
      <p class="phonetic">${escapeHTML(entry.phonetic || 'Pronunciation not provided')}${entry.offline?' · <span class="muted">Cached result</span>':''}</p>
      ${meaningHTML}${chips('Synonyms',entry.synonyms)}${chips('Antonyms',entry.antonyms)}
      <div class="word-form">
        <label>Personal note<input id="wordNote" maxlength="500" placeholder="Write a memory or example…" value="${escapeHTML(savedItem?.note || '')}"></label>
        <label>Tags<input id="wordTags" maxlength="160" placeholder="e.g. exams, new words" value="${escapeHTML((savedItem?.tags || []).join(', '))}"></label>
        <div class="full actions"><button id="saveWord" class="primary" type="button">${savedItem?'Update saved word':'＋ Save to wordbook'}</button>${savedItem?'<button id="removeWord" class="danger" type="button">Remove from wordbook</button>':''}</div>
      </div>
    </article>`;
  if(entry.audio) $('#playAudio').addEventListener('click', async()=>{
    try { const audio = new Audio(entry.audio); await audio.play(); }
    catch { toast('Pronunciation audio is unavailable on this device.'); }
  });
  $('#saveWord').addEventListener('click', saveCurrentWord);
  $('#removeWord')?.addEventListener('click',()=>removeWord(entry.word));
}
async function search(word) {
  const clean = word.trim(); if(!clean) { toast('Type a word to search.'); return; }
  setTab('search'); $('#query').value=clean; $('#suggestions').hidden=true;
  const id=++requestNumber; $('#searchView').innerHTML='<div class="empty-card"><p>Looking up your word…</p></div>';
  const result=await lookupWord(clean);
  if(id!==requestNumber || activeTab!=='search') return;
  if(result.error) { $('#searchView').innerHTML=`<div class="empty-card"><div class="empty-icon">⌕</div><h2>Word not found</h2><p class="muted">${escapeHTML(result.error)}</p></div>`; return; }
  recent=[result.word,...recent.filter(w=>w!==result.word)].slice(0,8); store.set('recent',recent);
  renderWord(result);
}
function saveCurrentWord() {
  if(!currentEntry) return;
  const old=saved.find(item=>item.word===currentEntry.word);
  const firstDefinition=Object.values(currentEntry.groups).flat()[0]?.definition || '';
  const item={word:currentEntry.word,phonetic:currentEntry.phonetic,meaning:firstDefinition,note:$('#wordNote').value.trim(),
    tags:$('#wordTags').value.split(',').map(t=>t.trim()).filter(Boolean),addedAt:old?.addedAt||todayISO(),
    box:old?.box||1,nextReview:old?.nextReview||todayISO()};
  saved=[item,...saved.filter(x=>x.word!==item.word)]; store.set('saved',saved); updateSavedCount();
  toast(old?'Word updated.':'Word saved to your wordbook.'); renderWord(currentEntry);
}
function removeWord(word) {
  saved=saved.filter(item=>item.word!==word);store.set('saved',saved);updateSavedCount();toast('Word removed.');renderWord(currentEntry);
}
function renderBook() {
  const root=$('#bookView');
  if(!saved.length){root.innerHTML='<div class="empty-card"><div class="empty-icon">▣</div><h2>Your wordbook is empty</h2><p class="muted">Search for a word and save it to start building your vocabulary.</p><button class="primary" data-goto-search type="button">Find a word</button></div>';return;}
  const tags=[...new Set(saved.flatMap(item=>item.tags))].sort();
  root.innerHTML=`<div class="toolbar"><input id="bookSearch" type="search" placeholder="Filter saved words…" aria-label="Filter saved words"><select id="tagFilter" aria-label="Filter by tag"><option value="">All tags</option>${tags.map(tag=>`<option value="${escapeHTML(tag)}">${escapeHTML(tag)}</option>`).join('')}</select><button id="exportCSV" class="secondary" type="button">Export CSV</button><button id="exportJSON" class="secondary" type="button">Export JSON</button></div><div id="bookList"></div>`;
  const draw=()=>{
    const term=$('#bookSearch').value.toLowerCase(), tag=$('#tagFilter').value;
    const filtered=saved.filter(item=>(item.word.includes(term)||item.meaning.toLowerCase().includes(term))&&(!tag||item.tags.includes(tag)));
    $('#bookList').innerHTML=filtered.length?filtered.map(item=>`<article class="book-item"><div><button class="book-word" data-lookup="${escapeHTML(item.word)}" type="button">${escapeHTML(item.word)}</button><div>${escapeHTML(item.meaning)}</div><small class="muted">${escapeHTML(item.note)}${item.tags.length?' · '+escapeHTML(item.tags.join(', ')):''}</small><div><small class="muted">Next review: ${escapeHTML(item.nextReview)}</small></div></div><button class="danger" data-delete="${escapeHTML(item.word)}" type="button">Delete</button></article>`).join(''):'<div class="empty-card"><p class="muted">No matching saved words.</p></div>';
  };
  $('#bookSearch').addEventListener('input',draw);$('#tagFilter').addEventListener('change',draw);draw();
  $('#exportCSV').addEventListener('click',()=>downloadFile('wordbook.csv',toCSV(saved),'text/csv;charset=utf-8'));
  $('#exportJSON').addEventListener('click',()=>downloadFile('wordbook.json',JSON.stringify(saved,null,2),'application/json'));
}
function toCSV(items) {
  const columns=['word','meaning','note','tags','addedAt','nextReview'];
  return [columns.join(','),...items.map(item=>columns.map(key=>csvCell(key==='tags'?item.tags.join('; '):item[key])).join(','))].join('\r\n');
}
function csvCell(value){let v=String(value??'');if(/^[=+\-@]/.test(v))v="'"+v;return '"'+v.replace(/"/g,'""')+'"';}
function downloadFile(name,content,type) {
  const blob=new Blob([content],{type}),url=URL.createObjectURL(blob),a=document.createElement('a');
  a.href=url;a.download=name;document.body.appendChild(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),1000);
}
function renderRevision() {
  const due=saved.filter(item=>item.nextReview<=todayISO());
  const root=$('#reviseView');
  if(!saved.length){root.innerHTML='<div class="empty-card"><h2>No words to revise yet</h2><p class="muted">Save some words first, then come back to practise.</p></div>';return;}
  if(!due.length){root.innerHTML=`<div class="empty-card"><div class="empty-icon">✓</div><h2>All caught up!</h2><p class="muted">You have ${saved.length} saved words. Nothing is due today.</p></div>`;return;}
  revisionCard=due[0];
  root.innerHTML=`<article class="review-card"><p class="eyebrow">WORD ${1} OF ${due.length} DUE TODAY</p><h2 class="review-word">${escapeHTML(revisionCard.word)}</h2><button id="revealMeaning" class="primary" type="button">Reveal meaning</button><div id="revealed" hidden><p>${escapeHTML(revisionCard.meaning||'Meaning not saved')}</p><p class="muted">${escapeHTML(revisionCard.note||'')}</p><p class="muted">How well did you remember?</p><div class="actions" style="justify-content:center"><button class="secondary" data-grade="unknown" type="button">Again</button><button class="secondary" data-grade="unsure" type="button">Hard</button><button class="primary" data-grade="known" type="button">Got it</button></div></div><p class="muted">${due.length} word${due.length===1?'':'s'} due · ${saved.length} saved total</p></article>`;
  $('#revealMeaning').addEventListener('click',()=>{$('#revealed').hidden=false;$('#revealMeaning').hidden=true;});
}
function gradeRevision(grade) {
  if(!revisionCard)return;
  const intervals={1:1,2:2,3:4,4:8,5:16};
  revisionCard.box=grade==='known'?Math.min((revisionCard.box||1)+1,5):grade==='unsure'?Math.max(1,revisionCard.box||1):1;
  revisionCard.nextReview=addDays(intervals[revisionCard.box]);store.set('saved',saved);toast(`Next review: ${revisionCard.nextReview}`);renderRevision();
}
function startQuiz() {
  const root=$('#quizView');
  const unique=[...new Map(saved.filter(item=>item.meaning).map(item=>[item.meaning,item])).values()];
  if(unique.length<4){root.innerHTML='<div class="empty-card"><div class="empty-icon">✓</div><h2>Build your quiz first</h2><p class="muted">Save at least four words with definitions to unlock the 10-question quiz.</p><button class="primary" data-goto-search type="button">Search words</button></div>';quizState=null;return;}
  const deck=shuffle(unique);
  const questions=Array.from({length:10},(_,i)=>deck[i%deck.length]);
  quizState={questions:shuffle(questions),index:0,score:0,locked:false};
  renderQuestion();
}
function renderQuestion() {
  const state=quizState,root=$('#quizView');
  if(!state)return;
  if(state.index>=state.questions.length){root.innerHTML=`<article class="quiz-card"><div class="empty-icon">✦</div><p class="eyebrow">QUIZ COMPLETE</p><h2 class="review-word">${state.score}/${state.questions.length}</h2><p class="muted">${state.score===state.questions.length?'Perfect score!':state.score>=Math.ceil(state.questions.length*.7)?'Great work. Keep practising!':'Good effort. Review your saved words and try again.'}</p><button id="retryQuiz" class="primary" type="button">Try again</button></article>`;$('#retryQuiz').addEventListener('click',startQuiz);return;}
  const question=state.questions[state.index],wrong=shuffle(state.questions.filter(item=>item.word!==question.word).map(item=>item.meaning)).slice(0,3);
  const choices=shuffle([question.meaning,...wrong]);
  root.innerHTML=`<article class="quiz-card"><p class="eyebrow">QUESTION ${state.index+1} OF ${state.questions.length}</p><div class="progress"><span style="width:${state.index/state.questions.length*100}%"></span></div><h2 class="review-word">${escapeHTML(question.word)}</h2><p class="muted">Choose the correct definition.</p><div class="choice-list">${choices.map((choice,i)=>`<button class="choice" data-choice="${i}" type="button">${escapeHTML(choice)}</button>`).join('')}</div><p id="quizFeedback" class="muted" aria-live="polite"></p></article>`;
  $$('.choice',root).forEach((button,i)=>button.addEventListener('click',()=>{
    if(state.locked)return;state.locked=true;
    const correct=choices[i]===question.meaning;
    if(correct)state.score++;
    $$('.choice',root).forEach((choice,j)=>{choice.disabled=true;if(choices[j]===question.meaning)choice.classList.add('correct');else if(j===i)choice.classList.add('wrong');});
    $('#quizFeedback').textContent=correct?'Correct!':'Not quite. The highlighted answer is correct.';
    const next=document.createElement('button');next.className='primary';next.textContent=state.index===state.questions.length-1?'See results':'Next question';next.type='button';next.style.marginTop='18px';
    next.addEventListener('click',()=>{state.index++;state.locked=false;renderQuestion();});root.querySelector('.choice-list').after(next);
  }));
}
function renderHome() {
  const index=Math.floor(Date.now()/86400000)%Math.max(words.length,1);
  const word=words[index]||'curiosity';$('#wordOfDay').textContent=word;
  $('#wordDayHint').textContent=`A new word to explore · ${new Date().toLocaleDateString(undefined,{month:'long',day:'numeric'})}`;
  $('#recentCount').textContent=recent.length;
  $('#recentWords').innerHTML=recent.length?recent.map(word=>`<button class="chip" data-lookup="${escapeHTML(word)}" type="button">${escapeHTML(word)}</button>`).join(''):'<span class="muted">Your searches will appear here.</span>';
}
function renderSuggestions() {
  const value=$('#query').value.trim().toLowerCase(),list=$('#suggestions');
  selectedSuggestion=-1;
  if(!value){list.hidden=true;list.innerHTML='';return;}
  const matches=words.filter(word=>word.startsWith(value)).slice(0,8);
  list.innerHTML=matches.map(word=>`<li role="option" aria-selected="false" data-suggestion="${escapeHTML(word)}">${escapeHTML(word)}</li>`).join('');
  list.hidden=!matches.length;
}
function chooseSuggestion(index) {
  const options=$$('#suggestions li');
  if(!options.length)return;
  selectedSuggestion=(index+options.length)%options.length;
  options.forEach((option,i)=>option.setAttribute('aria-selected',String(i===selectedSuggestion)));
  options[selectedSuggestion].scrollIntoView({block:'nearest'});
}
function loadWords() {
  return fetch('data/words.json').then(response=>{if(!response.ok)throw new Error('word-list');return response.json();})
    .then(list=>{if(!Array.isArray(list)||list.length<10000)throw new Error('invalid-word-list');words=list;})
    .catch(()=>{words=['ability','absent','abundant','accurate','achieve','ancient','benevolent','brief','candid','curious','diligent','eloquent','ephemeral','fragile','generous','humble','inevitable','journey','knowledge','lucid','meticulous','novel','obscure','persist','pragmatic','resilient','serene','tedious','ubiquitous','vivid','wisdom','zeal'];toast('Offline suggestion list could not be loaded.');});
}
function init() {
  updateSavedCount();renderHome();
  $('#query').addEventListener('input',()=>{clearTimeout(suggestionTimer);suggestionTimer=setTimeout(renderSuggestions,120);});
  $('#query').addEventListener('keydown',event=>{
    if(event.key==='ArrowDown'){event.preventDefault();chooseSuggestion(selectedSuggestion+1);}
    else if(event.key==='ArrowUp'){event.preventDefault();chooseSuggestion(selectedSuggestion<0?$$('#suggestions li').length-1:selectedSuggestion-1);}
    else if(event.key==='Escape')$('#suggestions').hidden=true;
    else if(event.key==='Enter'){event.preventDefault();const selected=$$('#suggestions li')[selectedSuggestion];search(selected?.dataset.suggestion||$('#query').value);}
  });
  $('#clearSearch').addEventListener('click',()=>{$('#query').value='';$('#suggestions').hidden=true;$('#query').focus();});
  $('#openWordDay').addEventListener('click',()=>search($('#wordOfDay').textContent));
  $$('.tab').forEach(button=>button.addEventListener('click',()=>setTab(button.dataset.tab)));
  document.addEventListener('click',event=>{
    const lookup=event.target.closest('[data-lookup]');if(lookup){search(lookup.dataset.lookup);return;}
    const del=event.target.closest('[data-delete]');if(del){removeWord(del.dataset.delete);renderBook();return;}
    if(event.target.closest('[data-grade]')){gradeRevision(event.target.closest('[data-grade]').dataset.grade);return;}
    if(event.target.closest('[data-goto-search]')){setTab('search');$('#query').focus();}
    if(!event.target.closest('.search-wrap'))$('#suggestions').hidden=true;
  });
  $('#themeToggle').addEventListener('click',()=>{
    const root=document.documentElement,theme=root.dataset.theme==='dark'?'light':'dark';
    root.dataset.theme=theme;store.set('theme',theme);
  });
  const theme=store.get('theme',null);if(theme)document.documentElement.dataset.theme=theme;
  loadWords().then(renderHome);
}
init();
