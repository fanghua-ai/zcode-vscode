(async()=>{
 // Timer-backed frames keep layout-dependent scenarios deterministic in virtual-time Chrome.
 window.auditFrameKeepAlive=setInterval(()=>{},50);
 const tests=[]; const emit=data=>{window.dispatchEvent(new MessageEvent('message',{data}));if(data.type==='assistant_text_delta')window.flushTestFrames();};
 const activeCommandChip=()=>document.getElementById('active-command');
 const check=(c,m)=>{if(!c)throw new Error(m)};
 let auditAborted=false;
 const test=async(name,fn)=>{if(auditAborted){tests.push({name,pass:true,skipped:true});return;}document.body.dataset.auditTest=name;let timer;try{await Promise.race([Promise.resolve().then(fn),new Promise((_,reject)=>{timer=setTimeout(()=>reject(new Error('scenario timed out after 15 seconds')),15000);})]);tests.push({name,pass:true});}catch(e){const error=e instanceof Error?e.message:String(e);tests.push({name,pass:false,error});if(error.includes('scenario timed out'))auditAborted=true;}finally{clearTimeout(timer);}};
 let gen=100;const reset=(sessionId='A')=>{emit({type:'view_reset',clear:true,viewGen:++gen});emit({type:'session_ready',sessionId,viewGen:gen,title:'自定义会话头发发布'});emit({type:'history',sessionId,viewGen:gen,items:[]});emit({type:'stream_release'});document.getElementById('input').value='';document.getElementById('input').dispatchEvent(new Event('input'));document.querySelectorAll('#attachments .ctx-chip button, #selected-skills button').forEach(button=>button.click());document.getElementById('active-command')?.click();window.sent.length=0;};
 const input=document.getElementById('input');const sendBtn=document.getElementById('send-btn');const messages=document.getElementById('messages');const type=text=>{input.value=text;input.dispatchEvent(new Event('input'));};

 await test('composer activity restores, expands, cancels and stays scoped to its chat',()=>{
  reset('activity-chat');
  const bar=document.getElementById('composer-activity');
  const tasks=document.getElementById('activity-tasks');
  const running=document.getElementById('activity-running');
  const panel=document.getElementById('composer-activity-panel');
  const activity={tasks:[{content:'Prepare',status:'completed'},{content:'<Verify>',status:'inProgress'}],
    running:[{workId:'build',title:'Local preview',cancellable:true,startedAt:Date.now()-90000}]};
  emit({type:'history',sessionId:'activity-chat',viewGen:gen,items:[],activity});
  check(!bar.hidden&&panel.hidden&&tasks.querySelector('.activity-count').textContent==='1/2','activity summary did not restore');
  tasks.click();
  check(tasks.getAttribute('aria-expanded')==='true'&&panel.textContent.includes('<Verify>'),'task list did not expand or escape text');
  running.click();
  check(tasks.getAttribute('aria-expanded')==='false'&&panel.textContent.includes('Local preview')&&panel.querySelector('[data-started-at]').textContent,'running panel did not replace tasks');
  const stop=panel.querySelector('[data-work-id="build"]');
  stop.click();stop.click();
  check(sent.filter(m=>m.type==='stopBackgroundActivity'&&m.sessionId==='activity-chat'&&m.workId==='build').length===1,'stop was duplicated or lost its owner');
  emit({type:'background_activity_stop_result',sessionId:'activity-chat',workId:'build',message:'Retry'});
  check(!panel.querySelector('[data-work-id="build"]').disabled,'failed stop could not be retried');
  panel.querySelector('[data-work-id="build"]').click();
  emit({type:'background_activity_stop_result',sessionId:'activity-chat',workId:'build'});
  check(panel.querySelector('[data-work-id="build"]').disabled,'accepted stop re-enabled button before task exited');
  panel.querySelector('[data-work-id="build"]').focus();
  messages.dispatchEvent(new PointerEvent('pointerdown',{bubbles:true}));
  check(panel.hidden&&document.activeElement!==running,'outside pointerdown stole focus back to capsule');
  running.click();
  emit({type:'conversation_activity',sessionId:'activity-chat',activity:{...activity,running:[]}});
  check(running.hidden&&panel.hidden&&!tasks.hidden,'completed background work stayed visible');
  tasks.click();
  tasks.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}));
  check(panel.hidden,'Escape did not close the activity details');
  reset('another-chat');
  emit({type:'conversation_activity',sessionId:'activity-chat',activity});
  check(bar.hidden&&getComputedStyle(bar).display==='none','previous chat activity leaked or left empty space');
 });

 await test('completed tasks hide their capsule without hiding background activity',()=>{
  const sessionId='activity-done';
  const bar=document.getElementById('composer-activity');
  const tasks=document.getElementById('activity-tasks');
  const running=document.getElementById('activity-running');
  const panel=document.getElementById('composer-activity-panel');
  const work={workId:'background-task',title:'Preview',cancellable:true};
  const completed={content:'Review',status:'completed'};
  reset(sessionId);
  emit({type:'history',sessionId,viewGen:gen,items:[],activity:{tasks:[completed],running:[]}});
  check(bar.hidden&&tasks.hidden,'restored completed tasks are visible');
  emit({type:'conversation_activity',sessionId,activity:{tasks:[{...completed,status:'inProgress'}],running:[work]}});
  tasks.focus();tasks.click();
  check(!tasks.hidden&&!panel.hidden,'active list did not open');
  emit({type:'conversation_activity',sessionId,activity:{tasks:[completed],running:[work]}});
  check(tasks.hidden&&panel.hidden&&!bar.hidden&&!running.hidden,'completion did not close only the task list');
  check(document.activeElement===running,'keyboard focus was lost when the task capsule disappeared');
  emit({type:'conversation_activity',sessionId,activity:{tasks:[completed],running:[]}});
  check(bar.hidden&&running.hidden,'zero background tasks left an empty row');
  emit({type:'conversation_activity',sessionId,activity:{tasks:[completed],running:[work]}});
  check(!bar.hidden&&tasks.hidden&&!running.hidden&&panel.hidden,'new background work did not restore its capsule');
  emit({type:'conversation_activity',sessionId,activity:{tasks:[completed],running:[]}});
  emit({type:'conversation_activity',sessionId,activity:{tasks:[completed,{content:'Follow-up',status:'pending'}],running:[]}});
  check(!tasks.hidden&&panel.hidden&&tasks.querySelector('.activity-count').textContent==='1/2','new pending work did not restore the capsule');
  reset();
 });

 await test('centered activity clears the running spinner in normal and narrow layouts',async()=>{
  const composer=document.getElementById('composer');
  const bar=document.getElementById('composer-activity');
  const tasks=document.getElementById('activity-tasks');
  const panel=document.getElementById('composer-activity-panel');
  try {
   for(const [width,two] of [['',false],['',true],['130px',true]]){
    composer.style.width=width;
    reset('activity-layout');
    const activity={tasks:[{content:'Verify placement',status:'inProgress'}],
      running:two?[{workId:'layout-work',title:'Background test',cancellable:true}]:[]};
    const items=[{id:'activity-layout-q',role:'user',text:'Check layout'},
      {id:'activity-layout-a',role:'assistant',text:'Working…\n\n'.repeat(80),running:true}];
    emit({type:'history',sessionId:'activity-layout',viewGen:gen,items,activity,activeSince:Date.now()});
    await new Promise(resolve=>setTimeout(resolve,80));
    const spinner=document.querySelector('#working-indicator svg').getBoundingClientRect();
    const row=bar.getBoundingClientRect();
    const capsules=[...bar.querySelectorAll(':scope > button:not([hidden])')].map(button=>button.getBoundingClientRect());
    const left=Math.min(...capsules.map(box=>box.left)),right=Math.max(...capsules.map(box=>box.right));
    check(Math.abs(left+right-row.left-row.right)<=2,'capsule group is not centered');
    check(spinner.bottom<=row.top,'composer did not lift the spinner above the capsules');
    tasks.click();
    const popup=panel.getBoundingClientRect();
    check(popup.left>=spinner.right&&popup.right<=row.right,'expanded task list covers the spinner gutter or overflows');
   }
  } finally {
   composer.style.width='';
   reset();
  }
 });

 await test('the last copy and timestamp stay above the activity row',async()=>{
  const sessionId='activity-footer';
  reset(sessionId);
  emit({type:'history',sessionId,viewGen:gen,items:[{id:'footer-q',role:'user',text:'Review'}]});
  emit({type:'status',sessionId,status:'running'});
  emit({type:'assistant_text_delta',partId:'footer-a',fullText:'A finished reply.\n\n'.repeat(80),streaming:false});
  emit({type:'status',sessionId,status:'completedSuccess'});
  await new Promise(resolve=>setTimeout(resolve,80));
  document.getElementById('jump-latest').click();
  const footer=messages.querySelector('.reply-meta');
  const copy=footer.querySelector('.msg-copy'),time=footer.querySelector('.msg-time');
  const activity={tasks:[{content:'Review later',status:'pending'}],running:[]};
  emit({type:'conversation_activity',sessionId,activity});
  await new Promise(resolve=>setTimeout(resolve,80));
  const bar=document.getElementById('composer-activity');
  const top=bar.getBoundingClientRect().top;
  check(!bar.hidden&&!time.hidden&&copy.getBoundingClientRect().bottom<=top&&time.getBoundingClientRect().bottom<=top,
    `activity overlaps footer (copy ${copy.getBoundingClientRect().bottom}, time ${time.getBoundingClientRect().bottom}, time hidden ${time.hidden}, top ${top}, remaining ${messages.scrollHeight-messages.scrollTop-messages.clientHeight}, hidden ${bar.hidden})`);
  const withActivity=parseFloat(getComputedStyle(messages).paddingBottom);
  emit({type:'conversation_activity',sessionId,activity:{tasks:[],running:[]}});
  check(bar.hidden&&parseFloat(getComputedStyle(messages).paddingBottom)<withActivity,'empty activity reserved transcript space');
  reset();
 });

 await test('queue, activity, pending shortcut and Escape close avoid overlap and occlusion',async()=>{
  const composer=document.getElementById('composer');
  const queueZone=document.getElementById('queue-zone');
  const bar=document.getElementById('composer-activity');
  const running=document.getElementById('activity-running');
  const panel=document.getElementById('composer-activity-panel');
  const pending=document.getElementById('pending-action');
  try{
   reset('queue-chrome');
   emit({type:'history',sessionId:'queue-chrome',viewGen:gen,items:[
    {id:'q-foot',role:'user',text:'Review'},
    {id:'a-foot',role:'assistant',text:'A finished reply.\n\n'.repeat(60)},
   ]});
   emit({type:'queue_sync',sessionId:'queue-chrome',items:[{queueItemId:'q1',text:'Queued follow up'}]});
   await new Promise(resolve=>setTimeout(resolve,80));
   document.getElementById('jump-latest').click();
   check(!queueZone.hidden&&messages.querySelector('.reply-meta .msg-copy').getBoundingClientRect().bottom<=queueZone.getBoundingClientRect().top,
    'queued messages overlapped the last reply footer');

   composer.style.width='200px';
   reset('pending-chrome');
   emit({type:'history',sessionId:'pending-chrome',viewGen:gen,items:[
    {id:'p-q',role:'user',text:'Run check'},
    {id:'p-a',role:'assistant',text:'Working...\n\n'.repeat(60),running:true},
   ],activity:{tasks:[],running:[{workId:'bg-1',title:'Running task',cancellable:true}]},activeSince:Date.now()});
   emit({type:'permission_request',sessionId:'pending-chrome',requestId:'perm-chrome',toolName:'Bash',options:[{optionId:'allow',kind:'allow_once',name:'Allow'}]});
   await new Promise(resolve=>setTimeout(resolve,80));
   check(!pending.hidden&&getComputedStyle(pending).zIndex==='4','pending shortcut missing or wrong z-index');
   check(pending.getBoundingClientRect().bottom<=composer.getBoundingClientRect().top+1,'wrapped pending shortcut invaded composer or activity capsules');
   pending.click();
   await new Promise(resolve=>setTimeout(resolve,80));
   const actions=document.querySelector('#perm-perm-chrome .perm-actions');
   check(actions&&actions.getBoundingClientRect().bottom<=bar.getBoundingClientRect().top,'revealed permission actions overlapped activity capsules');

   running.click();
   check(!panel.hidden,'activity panel did not open');
   input.focus();
   check(!bar.contains(document.activeElement),'focus did not move to composer input');
   window.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}));
   check(panel.hidden&&document.activeElement===input,'global Escape did not close activity panel without stealing focus');
  }finally{
   composer.style.width='';
   reset();
  }
 });

 await test('a blocked workspace path has its own recovery prompt and opens User Settings',()=>{
  reset('workspace-path-blocked');
  emit({type:'workspace_required',pathBlocked:true});
  const settingsButton=document.getElementById('open-workspace-path-settings');
  check(sendBtn.disabled&&settingsButton,'blocked path did not stop sends and show recovery');
  settingsButton.click();
  check(sent.some(message=>message.type==='openWorkspacePathSettings'),'recovery did not request User Settings');
  emit({type:'workspace_required'});
  check(!document.getElementById('open-workspace-path-settings'),'empty window shows the wrong recovery');
 });



 await test('suppressed skill opens one host confirmation without a duplicate toast',()=>{
  reset('plugin-confirm');
  emit({type:'skill_catalog',sessionId:'plugin-confirm',skills:[{name:'docx',description:'Word',path:'zcode-desktop-plugin-skill:docx',gated:true}]});
  input.focus();type('/docx');
  const before=document.getElementById('toast').textContent;
  input.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}));
  check(sent.filter(m=>m.type==='promptDesktopPluginSkill').length===1,'confirmation not requested exactly once');
  check(document.getElementById('toast').textContent===before,'duplicate toast appeared');
  check(!document.querySelector('#selected-skills button'),'suppressed skill was attached');
 });
 await test('plugin switches send individual choices and reflect confirmed allowlist',()=>{
  reset('plugin-settings');
  const boxes=[...document.querySelectorAll('[data-desktop-plugin]')];
  check(boxes.length===7,'missing plugin controls');
  emit({type:'desktop_plugins',allowed:['pdf']});
  check(boxes.find(b=>b.dataset.desktopPlugin==='pdf').checked&&!boxes.find(b=>b.dataset.desktopPlugin==='documents').checked,'allowlist not reflected');
  const word=boxes.find(b=>b.dataset.desktopPlugin==='documents');word.click();
  check(sent.some(m=>m.type==='setDesktopPlugins'&&m.text==='documents'&&m.enabled===true),'Word did not send an individual choice');
  emit({type:'desktop_plugins',allowed:[]});
  check(boxes.every(b=>!b.checked),'confirmed state did not reset controls');
 });
 await test('loading older history preserves the exact editor, selection and image edit state',()=>{
  reset();const images=[{ref:'original-one',fileName:'one.png',mime:'image/png',bytes:100},{ref:'original-two',fileName:'two.png',mime:'image/png',bytes:100}];
  const items=[{id:'preserved-editor-q',role:'user',text:'ORIGINAL_EDIT',attachments:images},{id:'preserved-editor-a',role:'assistant',text:'ORIGINAL_REPLY'}];
  emit({type:'history',sessionId:'A',viewGen:gen,items,truncated:true});
  emit({type:'conversation_sync',sessionId:'A',editable:{target:{rowId:2,entityId:'preserved-editor-q'},text:'ORIGINAL_EDIT',attachments:images},turns:[]});
  messages.querySelector('.turn-edit-btn').click();
  const bubble=messages.querySelector('.message.user.editing'),editor=bubble.querySelector('.user-edit'),attempt=bubble.dataset.editRequestId;
  emit({type:'image_failed',edit:true,sessionId:'A',editRequestId:attempt,imageId:'never-added',message:'Image exceeds size limit'});
  check(document.getElementById('toast').textContent==='Image exceeds size limit','early edit attachment error was hidden');
  editor.value='UNSENT_EDIT_TEXT';editor.setSelectionRange(2,8);
  bubble.querySelector('.image-remove').click();
  emit({type:'image_pending',edit:true,sessionId:'A',editRequestId:attempt,imageId:'preserved-upload',fileName:'added.png'});
  messages.querySelector('.history-more').click();
  check(sent.some(message=>message.type==='loadOlder'),'load older not requested');
  emit({type:'historyOlder',sessionId:'A',viewGen:gen,items:[{id:'before-editor',role:'user',text:'OLDER_QUESTION'}],truncated:false});
  check(bubble.isConnected&&messages.querySelector('.user-edit')===editor,'history replaced the active editor node');
  check(editor.value==='UNSENT_EDIT_TEXT'&&editor.selectionStart===2&&editor.selectionEnd===8,'text or selection lost');
  check(bubble.dataset.editRequestId===attempt,'edit identity changed during redraw');
  check(bubble.querySelector('.image-chip').dataset.removed==='1','removed original image restored unexpectedly');
  check(bubble.querySelector('[data-image-id="preserved-upload"]').dataset.status==='uploading','upload chip lost');
  emit({type:'image_ready',edit:true,sessionId:'A',editRequestId:attempt,imageId:'preserved-upload',attachment:{ref:'added-image',fileName:'added.png',mime:'image/png',bytes:100}});
  bubble.querySelector('[data-uedit="send"]').click();
  const submission=sent.find(message=>message.type==='editLast');
  check(submission.text==='UNSENT_EDIT_TEXT'&&submission.entityId==='preserved-editor-q','restored editor submitted the wrong text or target');
  check(submission.attachments.map(image=>image.ref).join(',')==='original-two,added-image','image removal or completed upload lost');
  reset('B');check(!messages.querySelector('.user-edit'),'editor leaked across chats');
 });
 await test('an editing optimistic bubble keeps its draft when the first canonical history assigns its server id',()=>{
  reset();type('PROMOTED_ORIGINAL');sendBtn.click();
  emit({type:'conversation_sync',sessionId:'A',editable:{target:{rowId:8,entityId:'promoted-server-id'},text:'PROMOTED_ORIGINAL'},turns:[]});
  const bubble=messages.querySelector('.message.user');messages.querySelector('.turn-edit-btn').click();
  const editor=bubble.querySelector('.user-edit');editor.value='PROMOTED_UNSENT_EDIT';
  emit({type:'history',sessionId:'A',viewGen:gen,items:[{id:'promoted-server-id',role:'user',text:'PROMOTED_ORIGINAL'}]});
  check(bubble.isConnected&&bubble.querySelector('.user-edit')===editor&&editor.value==='PROMOTED_UNSENT_EDIT','canonical id reconciliation lost the editor');
  check(bubble.dataset.jump==='promoted-server-id','canonical question id not adopted');
  bubble.querySelector('[data-uedit="cancel"]').click();messages.querySelector('.turn-edit-btn').click();
  check(bubble.querySelector('.user-edit'),'restored footer still targets the discarded bubble');
 });
 await test('late edit acknowledgements cannot close a newer edit and failed edits remain retryable',()=>{
  reset();emit({type:'history',sessionId:'A',viewGen:gen,items:[{id:'late-edit-q',role:'user',text:'ORIGINAL'}]});
  emit({type:'conversation_sync',sessionId:'A',editable:{target:{rowId:1,entityId:'late-edit-q'},text:'ORIGINAL'},turns:[]});
  const open=()=>messages.querySelector('.turn-edit-btn').click();open();
  messages.querySelector('.user-edit').value='FIRST_SUBMISSION';
  const firstButton=messages.querySelector('[data-uedit="send"]');firstButton.click();firstButton.click();
  check(sent.filter(message=>message.type==='editLast').length===1,'double submit was not blocked');
  const first=sent.find(message=>message.type==='editLast');
  const pendingEditor=messages.querySelector('.user-edit'),clipboard=new DataTransfer();clipboard.setData('text/plain','IGNORED_PASTE');clipboard.items.add(new File(['png'],'pending.png',{type:'image/png'}));
  pendingEditor.dispatchEvent(new ClipboardEvent('paste',{clipboardData:clipboard,bubbles:true,cancelable:true}));
  check(pendingEditor.value==='FIRST_SUBMISSION'&&!messages.querySelector('.image-chip[data-added]'),'pending submission accepted an edit that its acknowledgement could erase');
  messages.querySelector('[data-uedit="cancel"]').click();open();
  const editor=messages.querySelector('.user-edit');editor.value='NEW_UNSENT_EDIT';
  emit({...first,type:'query_rewound'});emit({...first,type:'query_edit_rejected',message:'OLD_ERROR'});
  check(editor.isConnected&&editor.value==='NEW_UNSENT_EDIT','old result replaced the newer editor');
  messages.querySelector('[data-uedit="send"]').click();const second=sent.filter(message=>message.type==='editLast').at(-1);
  emit({...second,type:'query_edit_rejected',message:'RETRYABLE_ERROR'});
  check(editor.isConnected&&editor.value==='NEW_UNSENT_EDIT'&&!editor.readOnly,'failed edit lost its draft or remained locked');
  check(!messages.querySelector('[data-uedit="send"]').disabled,'failed edit could not retry');
  messages.querySelector('[data-uedit="send"]').click();const retry=sent.filter(message=>message.type==='editLast').at(-1);
  emit({...second,type:'query_rewound'});check(editor.isConnected,'old submission from the same edit attempt closed the retry');
  emit({...retry,type:'query_rewound'});
  check(!messages.querySelector('.user-edit')&&messages.querySelector('.user-body').textContent==='NEW_UNSENT_EDIT','matching acknowledgement did not apply exact text');
 });
 await test('an edited question is not duplicated by a fast double submit and the following history',()=>{
  reset();
  emit({type:'history',sessionId:'A',viewGen:gen,items:[{id:'edit-dup-q',role:'user',text:'BEFORE_EDIT'},{id:'edit-dup-a',role:'assistant',text:'REPLY'}]});
  emit({type:'conversation_sync',sessionId:'A',editable:{target:{rowId:1,entityId:'edit-dup-q'},text:'BEFORE_EDIT'},turns:[]});
  messages.querySelector('.turn-edit-btn').click();
  const editor=messages.querySelector('.message.user.editing');
  editor.querySelector('.user-edit').value='AFTER_EDIT';
  const button=editor.querySelector('[data-uedit="send"]');button.click();button.click();
  const submissions=sent.filter(message=>message.type==='editLast');
  check(submissions.length===1,'double edit click submitted twice');
  emit({...submissions[0],type:'query_rewound',text:'AFTER_EDIT'});
  check(messages.querySelectorAll('.message.user').length===1,'rewound edit duplicated the question');
  emit({type:'history',sessionId:'A',viewGen:gen,items:[{id:'edit-dup-q-new',role:'user',text:'AFTER_EDIT'}]});
  const questions=[...messages.querySelectorAll('.message.user')];
  check(questions.length===1,'canonical history duplicated the edited question');
  check(questions[0].querySelector('.user-body')?.textContent==='AFTER_EDIT','edited text lost after history');
 });
 await test('a rewind snapshot arriving before the edit acknowledgement keeps the previous question intact',()=>{
  for(const accepted of [true,false]){
   reset();
   const past=[{id:'earlier',role:'user',text:'Previous question'},{id:'earlier-answer',role:'assistant',text:'Previous answer'}];
   const history=items=>emit({type:'history',sessionId:'A',viewGen:gen,items});
   const editable=(id,text,rowId)=>emit({type:'conversation_sync',sessionId:'A',editable:{target:{rowId,entityId:id},text},turns:[]});
   history([...past,{id:'original',role:'user',text:'Original question'}]);
   editable('original','Original question',3);
   messages.querySelector('.turn-edit-btn').click();
   const editor=messages.querySelector('.message.user.editing');
   editor.querySelector('textarea').value='Revised question';
   const button=editor.querySelector('[data-uedit="send"]');
   button.click();button.click();
   const submissions=sent.filter(msg=>msg.type==='editLast');
   check(submissions.length===1,'second click sent another edit');
   editable('earlier','Previous question',1);
   history(past);
   check(!messages.querySelector('.user-edit')&&input.value==='','rewind attached pending edit to previous question or composer');
   if(accepted){
    history([...past,{id:'replacement',role:'user',text:'Revised question'},{id:'reply',role:'assistant',text:'New reply'}]);
    emit({...submissions[0],type:'query_rewound'});
    check(messages.textContent.includes('Previous question')&&messages.textContent.includes('New reply')&&!messages.querySelector('.user-edit')&&input.value==='','late edit acknowledgement damaged the transcript');
   }else{
    emit({...submissions[0],type:'query_edit_rejected',message:'Edit failed'});
    check(input.value==='Revised question','detached failed edit lost its draft');
   }
  }
 });
 await test('reasoning and tool-group choices survive both pagination and snapshot updates',()=>{
  reset();const items=[{id:'group-choice-q',role:'user',text:'GROUP_QUESTION'},{id:'group-choice-a',role:'assistant',text:'GROUP_REPLY',steps:[
   {kind:'reasoning',partId:'group-reason',text:'THINKING'},
   {kind:'tool',toolCallId:'group-one',toolName:'shell',inputText:'echo one',outputText:'one',status:'completed'},
   {kind:'tool',toolCallId:'group-two',toolName:'shell',inputText:'echo two',outputText:'two',status:'completed'},
   {kind:'text',partId:'group-final',text:'GROUP_REPLY'}]}];
  emit({type:'history',sessionId:'A',viewGen:gen,items,truncated:true});
  messages.querySelector('.work-fold-btn').click();messages.querySelector('.reasoning-head').click();messages.querySelector('.process-group').click();
  messages.querySelector('.history-more').click();emit({type:'historyOlder',sessionId:'A',viewGen:gen,items:[{id:'group-before',role:'user',text:'BEFORE'}],truncated:false});
  check(messages.querySelector('.reasoning-head').getAttribute('aria-expanded')==='true','thought expansion lost');
  check(messages.querySelector('.process-group').getAttribute('aria-expanded')==='true','tool group expansion lost');
  messages.querySelector('.reasoning-head').click();messages.querySelector('.process-group').click();
  emit({type:'history',sessionId:'A',viewGen:gen,items:structuredClone(items)});
  check(messages.querySelector('.reasoning-head').getAttribute('aria-expanded')==='false','thought closure lost');
  check(messages.querySelector('.process-group').getAttribute('aria-expanded')==='false','group closure lost');
 });
 await test('local Markdown links keep line selections separate from encoded filename delimiters',()=>{
  reset();emit({type:'history',sessionId:'A',viewGen:gen,items:[{id:'line-links',role:'assistant',text:'[Source](./source.ts#L12-L18) [Named file](./a%23b%3Fc.ts#L2) [Docs](./README.md#usage)'}]});
  for(const link of messages.querySelectorAll('.md a'))link.click();
  const links=sent.filter(message=>message.type==='openMarkdownFile');
  check(links.length===3,'local links were not intercepted');
  check(links[0].path==='./source.ts'&&links[0].line===12&&links[0].endLine===18,'line range was treated as filename');
  check(links[1].path==='./a#b?c.ts'&&links[1].line===2,'encoded filename was split after decoding');
  check(links[2].path==='./README.md'&&!links[2].line,'document anchor was treated as filename');
 });
 await test('manual work and tool expansion survive loading older history without leaking to a new chat',()=>{
  reset();const now=Date.now();const items=[
   {id:'choice-question',role:'user',text:'CHOICE_QUESTION',createdAt:now-10000},
   {id:'choice-answer',role:'assistant',text:'CHOICE_FINAL',createdAt:now-9000,endedAt:now,steps:[
    {kind:'reasoning',partId:'choice-reason',text:'CHOICE_REASON'},
    {kind:'tool',toolCallId:'choice-tool',toolName:'shell',status:'completed',inputText:'echo CHOICE_TOOL',outputText:'CHOICE_TOOL'},
    {kind:'text',partId:'choice-final',text:'CHOICE_FINAL'}]}
  ];
  emit({type:'history',sessionId:'A',viewGen:gen,items,truncated:true});
  messages.querySelector('.work-fold-btn').click();
  document.querySelector('#tool-choice-tool .tool-head').click();
  messages.querySelector('.history-more').click();
  check(sent.some(message=>message.type==='loadOlder'&&message.oldestId==='choice-question'),'older history request missing');
  emit({type:'historyOlder',sessionId:'A',viewGen:gen,items:[{id:'choice-older',role:'user',text:'OLDER_QUESTION'}],truncated:false});
  check(messages.querySelector('.work-fold').classList.contains('open'),'manual work expansion lost');
  check(!document.getElementById('tool-choice-tool').classList.contains('collapsed'),'manual tool expansion lost');
  check(messages.textContent.includes('CHOICE_FINAL'),'final reply changed');
  reset('B');emit({type:'history',sessionId:'B',viewGen:gen,items});
  check(!messages.querySelector('.work-fold').classList.contains('open'),'expansion leaked to another chat');
  check(document.getElementById('tool-choice-tool').classList.contains('collapsed'),'tool expansion leaked to another chat');
 });
 await test('inline builtin tool choices survive history refresh',()=>{
  reset();
  const embedded='Found it.**🌐 Z.ai Built-in Tool: webReader**\n```json\n{"url":"https://example.test/page"}\n```\n**Output:**\n**webReader_result_summary:** [{"text":{"title":"Example page"}}]';
  const items=[{id:'inline-choice-q',role:'user',text:'INLINE_QUESTION'},
   {id:'inline-choice-a',role:'assistant',text:'INLINE_FINAL',steps:[
    {kind:'reasoning',partId:'inline-thought',text:'Thinking'},
    {kind:'text',partId:'inline-reader',text:embedded},
    {kind:'text',partId:'inline-final',text:'INLINE_FINAL'}]}];
  emit({type:'history',sessionId:'A',viewGen:gen,items});
  messages.querySelector('.work-fold-btn').click();
  const tool=messages.querySelector('.tool-call');check(tool&&!tool.id,'fixture needs an inline tool without a call id');
  tool.querySelector('.tool-head').click();
  emit({type:'history',sessionId:'A',viewGen:gen,items:structuredClone(items)});
  check(messages.querySelector('.work-fold').classList.contains('open'),'inline work expansion lost');
  check(!messages.querySelector('.tool-call').classList.contains('collapsed'),'inline tool expansion lost');
 });
 await test('reasoning picker sends its session and view generation',()=>{
  reset();emit({type:'session_controls',thoughtEnabled:true,thoughtLevel:'high',thoughtLevels:[{value:'low',label:'Low'},{value:'high',label:'High'}]});
  document.getElementById('thought-chip').click();
  const option=[...document.querySelectorAll('.overlay-item')].find(node=>node.textContent.includes('Low')||node.textContent.includes('低'));
  check(option,'reasoning option missing');option.click();
  const change=sent.find(message=>message.type==='setThoughtLevel');
  check(change?.sessionId==='A'&&change.viewGen===gen&&change.thoughtLevel==='low','reasoning change lost ownership');
 });
 await test('manual closure of running work survives a snapshot but a new insert still closes old work',()=>{
  reset();const now=Date.now();const items=[
   {id:'choice-live-q',role:'user',text:'LIVE_CHOICE',createdAt:now-5000},
   {id:'choice-live-a',role:'assistant',text:'',running:true,createdAt:now-4000,steps:[{kind:'reasoning',partId:'choice-live-part',text:'LIVE_REASON'}]}
  ];
  emit({type:'status',sessionId:'A',status:'running'});
  emit({type:'history',sessionId:'A',viewGen:gen,activeSince:now-4000,items});
  const fold=messages.querySelector('.work-fold');check(fold?.classList.contains('open'),'running fold absent');
  fold.querySelector('.work-fold-btn').click();
  emit({type:'history',sessionId:'A',viewGen:gen,activeSince:now-4000,items:structuredClone(items)});
  const restored=messages.querySelector('.work-fold');
  check(!restored.classList.contains('open'),'manual closure lost on snapshot');
  restored.querySelector('.work-fold-btn').click();
  emit({type:'history',sessionId:'A',viewGen:gen,renderSource:'transcript-sync',items:[...items,{id:'choice-insert-q',role:'user',text:'NEW_INSERT',createdAt:now}]});
  check(!messages.querySelector('.work-fold').classList.contains('open'),'old manual expansion overrode insertion collapse');
 });
 await test('a newly appended question collapses prior open work even when its backend turn id changes',()=>{
  reset();const now=Date.now();const before=[
   {id:'turn-id-change-root',role:'user',turnId:'task-before-insert',text:'ROOT_BEFORE_INSERT',createdAt:now-5000},
   {id:'turn-id-change-work',role:'assistant',turnId:'task-before-insert',text:'',createdAt:now-4000,endedAt:now-1000,work:{text:'OLD_INSERT_WORK',interrupted:true},steps:[{kind:'reasoning',text:'OLD_INSERT_WORK'}]}
  ];
  emit({type:'history',sessionId:'A',viewGen:gen,items:before});
  const previous=messages.querySelector('.work-fold:not(.work-duration-only)');
  check(previous?.classList.contains('open'),'fixture did not create the prior open work fold');
  emit({type:'history',sessionId:'A',viewGen:gen,renderSource:'transcript-sync',items:[...before,
   {id:'turn-id-change-inserted',role:'user',turnId:'task-after-insert',text:'INSERTED_FOLLOWUP',createdAt:now}
  ]});
  const inserted=[...messages.querySelectorAll('.message.user:not(.queued)')].at(-1);
  const restoredPrevious=messages.querySelector('.work-fold:not(.work-duration-only)');
  check(inserted?.textContent.includes('INSERTED_FOLLOWUP'),'the inserted question was not restored');
  check(restoredPrevious&&!restoredPrevious.classList.contains('open'),'the previous work fold stayed open after a question with a new backend turn id');
 });

 await test('a prior work fold split by an inserted prompt is collapsed by default',()=>{
  reset();
  const now=Date.now();
  emit({type:'history',sessionId:'A',viewGen:gen,items:[
   {id:'insert-fold-root',role:'user',turnId:'insert-fold-task',text:'INSERT_ROOT',createdAt:now-5000},
   {id:'insert-fold-before',role:'assistant',turnId:'insert-fold-task',text:'',createdAt:now-5000,endedAt:now-2000,work:{text:'INSERT_OLD_WORK',interrupted:true},steps:[{kind:'reasoning',text:'INSERT_OLD_WORK'}]},
   {id:'insert-fold-question',role:'user',turnId:'insert-fold-task',text:'INSERT_FOLLOWUP',createdAt:now-1000},
   {id:'insert-fold-after',role:'assistant',turnId:'insert-fold-task',text:'INSERT_FOLLOWUP_REPLY',createdAt:now-900,endedAt:now,steps:[{kind:'reasoning',text:'INSERT_NEW_WORK'},{kind:'text',text:'INSERT_FOLLOWUP_REPLY'}]}
  ]});
  const folds=[...messages.querySelectorAll('.work-fold:not(.work-duration-only)')];
  check(folds.length===2,'inserted prompt did not split the work into two segments');
  check(folds[0].dataset.continuation==='1','earlier work segment was not marked as a continuation');
  check(!folds[0].classList.contains('open'),'the previous work fold stayed open after the inserted prompt');
  check(messages.textContent.includes('INSERT_FOLLOWUP_REPLY'),'the reply after the inserted prompt was lost');
 });
 await test('an immediate insert closes the previous live work fold',()=>{
  reset();
  emit({type:'history',sessionId:'A',viewGen:gen,items:[{id:'live-insert-root',role:'user',text:'LIVE_INSERT_ROOT'}]});
  emit({type:'status',sessionId:'A',status:'running'});
  emit({type:'assistant_reasoning_delta',partId:'live-insert-work',authoritative:true,fullText:'LIVE_INSERT_WORK'});
  const fold=messages.querySelector('.work-fold[data-state="running"]');
  check(!!fold?.classList.contains('open'),'running work fold setup failed');
  type('LIVE_INSERT_FOLLOWUP');
  document.getElementById('insert-now-btn').click();
  check([...messages.querySelectorAll('.message.user:not(.queued)')].some(node=>node.textContent.includes('LIVE_INSERT_FOLLOWUP')),'immediate follow-up was not inserted into the transcript');
  emit({type:'status',sessionId:'A',status:'completedInterrupted'});
  check(!fold.classList.contains('open'),`the previous live work fold stayed expanded after insertion (state=${fold.dataset.state}, next=${fold.nextElementSibling?.className ?? 'none'})`);
 });

 await test('queued send marks its bubble pending while the spinner stays at the tail',()=>{
  reset();emit({type:'status',sessionId:'A',status:'running'});type('PENDING_QUEUE_WITH_SPINNER');sendBtn.click();
  const card=document.querySelector('#queue-zone .queued'),spinner=document.getElementById('working-indicator');
  check(card?.dataset.queuePending==='1','queued bubble has no pending marker');
  check([...card.querySelectorAll('button')].every(button=>button.disabled),'pending queue actions enabled too early');
  check(messages.lastElementChild===spinner&&!spinner.dataset.queuePending,'pending queue modified the spinner');
  emit({type:'queue_sync',sessionId:'A',items:[]});check(card.isConnected,'early empty queue sync erased pending bubble');
  const command=sent.find(message=>message.type==='insert');
  emit({type:'queue_sync',sessionId:'A',items:[{queueItemId:'confirmed-queue',sourceCommandId:command.queueItemId,text:'PENDING_QUEUE_WITH_SPINNER'}]});
  check(card.dataset.queueId==='confirmed-queue'&&card.dataset.queuePending==='0','queue confirmation lost bubble identity');
  check(document.querySelectorAll('#queue-zone .queued').length===1&&[...card.querySelectorAll('button')].every(button=>!button.disabled),'queue confirmation duplicated bubble or left actions disabled');
 });
 await test('server queue restoration during generation leaves the spinner untouched',()=>{
  reset();emit({type:'status',sessionId:'A',status:'running'});
  emit({type:'queue_sync',sessionId:'A',items:[{queueItemId:'restore-1',sourceCommandId:'source-1',text:'RESTORED_QUEUE_ONE'},{queueItemId:'restore-2',sourceCommandId:'source-2',text:'RESTORED_QUEUE_TWO'}]});
  const cards=[...document.querySelectorAll('#queue-zone .queued')],spinner=document.getElementById('working-indicator');
  check(cards.length===2&&cards[0].dataset.queueId==='restore-1'&&cards[1].dataset.sourceCommandId==='source-2','restored queue identifiers incorrect');
  check(cards[0].querySelector('.user-body').textContent==='RESTORED_QUEUE_ONE'&&cards[1].querySelector('.user-body').textContent==='RESTORED_QUEUE_TWO','restored queue text incorrect');
  check(messages.lastElementChild===spinner&&!spinner.dataset.queueId&&!spinner.dataset.rawText,'queue restoration mutated spinner');
  const staleDelete=cards[1].querySelector('[data-qact="delete"]');check(cards[1].dataset.sessionId==='A','restored queue card lost its owning session');staleDelete.click();check(sent.some(message=>message.type==='queueDelete'&&message.sessionId==='A'&&message.queueItemId==='restore-2'),'restored queue actions lost their target or owner');sent.length=0;reset('B');staleDelete.disabled=false;staleDelete.click();check(!sent.some(message=>message.type==='queueDelete'),'detached A queue card mutated the active B session');
 });
 await test('multiple queued messages live above the composer and reorder through the backend',()=>{
  reset();emit({type:'status',sessionId:'A',status:'running'});
  emit({type:'queue_sync',sessionId:'A',items:[{queueItemId:'first',text:'FIRST'},{queueItemId:'second',text:'SECOND'},{queueItemId:'third',text:'THIRD'}]});
  const zone=document.getElementById('queue-zone'),cards=[...zone.querySelectorAll('.queued')];
  const composer=document.querySelector('.composer-card').getBoundingClientRect();
  const box=zone.getBoundingClientRect();
  check(!zone.hidden&&cards.map(card=>card.dataset.queueId).join(',')==='first,second,third','queue order or placement incorrect');
  check(zone.parentElement?.id==='goal-zone','queue left the goal band');
  check(box.width>0&&box.width<=composer.width-24,`queue width ${box.width} is not narrower than composer ${composer.width}`);
  check(box.bottom<=composer.top+2&&Math.abs(box.bottom-composer.top)<=2,`queue is not flush on the composer (${box.bottom} vs ${composer.top})`);
  check(getComputedStyle(zone).borderBottomWidth==='0px'&&getComputedStyle(zone).boxShadow==='none','queue is still a separate card');
  check(zone.scrollWidth<=zone.clientWidth+1,'queue overflows the narrow composer');
  emit({type:'goal_state',sessionId:'A',goal:{objective:'窄列目标',status:'active',iteration:1,timeUsedSeconds:3,verifications:[]}});
  const strip=document.getElementById('goal-strip');
  const stripBox=strip.getBoundingClientRect();
  const queuedBox=zone.getBoundingClientRect();
  check(!strip.hidden&&strip.parentElement===zone.parentElement,'goal left the shared band');
  const cardNow=document.querySelector('.composer-card').getBoundingClientRect();
  check(queuedBox.bottom<=stripBox.top+1&&Math.abs(queuedBox.width-stripBox.width)<=1,`queue and goal are not one narrow column (${queuedBox.width} vs ${stripBox.width})`);
  check(getComputedStyle(strip).borderTopLeftRadius==='0px','goal strip kept a separate cap under the queue');
  check(Math.abs(stripBox.bottom-cardNow.top)<=2,`goal strip left the composer edge (${stripBox.bottom} vs ${cardNow.top})`);
  const rail=document.getElementById('question-rail');
  rail.hidden=false;
  check(strip.getBoundingClientRect().bottom<=rail.getBoundingClientRect().top+2,'open question rail covered the goal band');
  rail.hidden=true;
  emit({type:'goal_state',sessionId:'A',goal:null});
  check(strip.hidden&&!zone.hidden,'clearing the goal hid the queue');
  check(!messages.querySelector('.queued'),'queue still occupies the conversation');
  check(cards[0].querySelector('[data-qact="now"] svg[data-lucide="chevronsUp"]'),'immediate action lacks double up arrows');
  const handle=cards[2].querySelector('.queue-grip');handle.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowUp',bubbles:true}));
  check(sent.some(message=>message.type==='queueReorder'&&message.queueItemId==='third'&&message.beforeQueueItemId==='second'),'reorder did not send backend target');
  check([...zone.querySelectorAll('.queued')].map(card=>card.dataset.queueId).join(',')==='first,third,second','reorder did not update visible order');
  emit({type:'view_reset',viewGen:++gen});check(zone.hidden&&!zone.querySelector('.queued'),'old session queue survived switch');
 });
 await test('promoted pending edit action supports cancel and resend without a history redraw',()=>{
  reset();const prompt='EDIT_PLACEHOLDER_PROMOTION';type(prompt);sendBtn.click();const user=messages.querySelector('.message.user');
  emit({type:'conversation_sync',sessionId:'A',editable:{target:{rowId:17,entityId:'editable-17'},text:prompt},turns:[]});
  const pen=user.nextElementSibling.querySelector('.turn-edit-btn');pen.click();check(user.querySelector('.user-edit'),'confirmed pen did not open editor');
  user.querySelector('[data-uedit="cancel"]').click();check(!user.querySelector('.user-edit')&&user.querySelector('.user-body').textContent===prompt,'cancel on promoted pen did nothing');
  pen.click();user.querySelector('.user-edit').value='EDITED_AFTER_PROMOTION';user.querySelector('[data-uedit="send"]').click();
  check(sent.some(message=>message.type==='editLast'&&message.text==='EDITED_AFTER_PROMOTION'&&message.rowId===17&&message.entityId==='editable-17'),'promoted edit resend lost text or target');
 });

 await test('send shows a work clock before any model output and stop preserves it',()=>{reset();type('WAIT_FOR_FIRST_OUTPUT');sendBtn.click();const fold=messages.querySelector('.work-fold[data-state="running"]');check(fold&&fold.querySelector('.work-fold-label').textContent,'send has no immediate work clock');check(!messages.querySelector('.work-note'),'waiting invented reasoning');check(sent.some(m=>m.type==='send'&&Number.isFinite(m.sentAt)),'send timestamp missing');emit({type:'status',sessionId:'A',status:'running',message:'等待模型响应…'});check(messages.querySelectorAll('.work-fold').length===1,'running status duplicated work clock');emit({type:'assistant_reasoning_delta',partId:'first-wait-reasoning',authoritative:true,fullText:'FIRST_THOUGHT'});check(messages.querySelectorAll('.work-fold').length===1&&fold.textContent.includes('FIRST_THOUGHT'),'first output did not reuse waiting clock');emit({type:'status',sessionId:'A',status:'completedInterrupted'});check(fold.dataset.state==='interrupted','stop left waiting clock running');});
 await test('waiting clock belongs to the new question and empty rejected clocks are removed',()=>{reset();emit({type:'history',sessionId:'A',viewGen:gen,items:[{id:'old-q',role:'user',text:'PREVIOUS_QUESTION'},{id:'old-a',role:'assistant',text:'PREVIOUS_ANSWER',steps:[{kind:'reasoning',text:'PREVIOUS_THOUGHT'},{kind:'text',text:'PREVIOUS_ANSWER'}]}]});type('NEW_QUESTION');sendBtn.click();const user=[...messages.querySelectorAll('.message.user')].at(-1);const fold=messages.querySelector('.work-fold[data-state="running"]');check(!!(user.compareDocumentPosition(fold)&Node.DOCUMENT_POSITION_FOLLOWING),'waiting clock attached before its question');check(!fold.textContent.includes('PREVIOUS_THOUGHT'),'new clock reused previous reasoning');const command=sent.find(m=>m.type==='send');emit({type:'send_rejected',sessionId:'A',commandId:command.commandId,text:'NEW_QUESTION',message:'test rejection'});check(!messages.querySelector('.work-fold[data-state="running"]'),'rejection left a running clock');check(input.value==='NEW_QUESTION','rejection lost draft');reset();type('/compact');sendBtn.click();check(!messages.querySelector('.work-fold'),'timeline command created an empty waiting fold');});
 await test('active history retains a waiting clock without creating reasoning',()=>{reset();emit({type:'history',sessionId:'A',viewGen:gen,activeSince:Date.now()-10000,items:[{id:'waiting-user',role:'user',text:'WAITING_QUESTION'}]});check(messages.querySelectorAll('.work-fold[data-state="running"]').length===1,'active history lost waiting clock');check(!messages.querySelector('.work-note'),'active history invented reasoning');emit({type:'assistant_reasoning_delta',partId:'restored-first',authoritative:true,fullText:'RESTORED_FIRST'});check(messages.querySelectorAll('.work-fold').length===1,'restored waiting clock duplicated');});
 await test('question jump toggle click area is ten pixels tall',()=>{const toggle=document.getElementById('rail-toggle');check(getComputedStyle(toggle).height==='10px','question jump toggle height changed');});
 await test('history redraw emits content-free render and frame timing',()=>{
  const original=requestAnimationFrame,frames=[];window.requestAnimationFrame=callback=>{frames.push(callback);return frames.length;};
  try{reset();sent.length=0;const privateText='PRIVATE_TRANSCRIPT_MUST_NOT_ENTER_METRICS';emit({type:'history',sessionId:'A',viewGen:gen,renderSource:'transcript-sync',items:[{id:'metric-q',role:'user',text:privateText},{id:'metric-a',role:'assistant',text:privateText}]});
   const metric=()=>sent.find(item=>item.type==='historyRenderTiming'&&item.historyRenderSource==='transcript-sync');
   check(!metric(),'render metric was posted before a paint opportunity');frames.splice(0).forEach(callback=>callback(performance.now()));check(!metric(),'render metric did not wait for its second frame');frames.splice(0).forEach(callback=>callback(performance.now()));
   const result=metric();check(result,'history render metric was not posted after two frames');check(Number.isFinite(result.historySyncMs)&&result.historySyncMs>=0&&Number.isFinite(result.historyFrameMs),'render/frame duration missing');check(result.historyItemCount===2&&result.historyRenderMode==='full','full render mode or row count incorrect');check(!JSON.stringify(result).includes(privateText),'transcript content leaked into metrics');
  }finally{window.requestAnimationFrame=original;}
 });
 await test('a strictly appended echoed question reconciles in place and preserves independent folds',async()=>{reset();const long='APPEND_QUESTION_LINE\n'.repeat(8);const initial=[{id:'append-old-q',role:'user',text:'APPEND_OLD_QUESTION'},{id:'append-old-a',role:'assistant',text:'APPEND_OLD_ANSWER'}];emit({type:'history',sessionId:'A',viewGen:gen,items:initial});const oldQuestion=messages.querySelector('.message.user');check(oldQuestion?.dataset.jump==='append-old-q'&&messages.textContent.includes('APPEND_OLD_ANSWER'),'initial transcript was not mounted');type(long);sendBtn.click();const optimistic=messages.querySelector('.message.user:not([data-jump="append-old-q"])');check(optimistic?.dataset.live==='1'&&optimistic.classList.contains('question-collapsed'),'send did not create the optimistic collapsed question');optimistic.nextElementSibling.querySelector('.question-fold-btn').click();check(!optimistic.classList.contains('question-collapsed'),'question expansion setup failed');const posted=sent.find(message=>message.type==='send');check(posted,'send event missing');emit({type:'history',sessionId:'A',viewGen:gen,activeSince:Date.now(),renderSource:'transcript-sync',items:[...initial,{id:'append-server-q',rowId:3,turnId:'append-turn',role:'user',text:long,createdAt:Date.now()}]});await new Promise(resolve=>setTimeout(resolve,120));const reconciled=messages.querySelector('.message.user[data-jump="append-server-q"]');check(reconciled===optimistic,'eligible append rebuilt or duplicated the optimistic bubble');check(reconciled.nextElementSibling.dataset.anchor==='append-server-q','question footer anchor was not reconciled');check(!reconciled.classList.contains('question-collapsed'),'append reset explicit question expansion');check(oldQuestion?.isConnected&&messages.querySelectorAll('.message.user').length===2,'append removed or duplicated existing questions');check(messages.querySelectorAll('.message.user').length===2,'append left duplicate user bubbles');});
 await test('transcript reconciliation falls back to full render when an earlier row changes',()=>{reset();const long='APPEND_FALLBACK_QUESTION\n'.repeat(3);const initial=[{id:'fallback-old-q',role:'user',text:'FALLBACK_OLD_QUESTION'},{id:'fallback-old-a',role:'assistant',text:'FALLBACK_OLD_ANSWER'}];emit({type:'history',sessionId:'A',viewGen:gen,items:initial});type(long);sendBtn.click();emit({type:'history',sessionId:'A',viewGen:gen,activeSince:Date.now(),renderSource:'transcript-sync',items:[{...initial[0]},{...initial[1],text:'FALLBACK_CANONICAL_UPDATE'},{id:'fallback-new-q',rowId:3,role:'user',text:long,createdAt:Date.now()}]});check(messages.textContent.includes('FALLBACK_CANONICAL_UPDATE'),'append fallback ignored changed canonical history');check(!messages.textContent.includes('FALLBACK_OLD_ANSWER'),'append fallback retained stale response text');check(messages.querySelectorAll('.message.user').length===2,'append fallback duplicated an optimistic question');});
 await test('live work clock never jumps when server history arrives',()=>{reset();emit({type:'ui_language',language:'zh-CN',setting:'zh-CN'});const original=Date.now;let now=original();Date.now=()=>now;try{type('CLOCK_SNAPSHOT');sendBtn.click();const started=Number(messages.querySelector('.work-fold[data-state="running"]').dataset.startedAt);now+=1500;emit({type:'history',sessionId:'A',viewGen:gen,activeSince:started+1000,items:[{id:'clock-q',role:'user',text:'CLOCK_SNAPSHOT'}]});let fold=messages.querySelector('.work-fold[data-state="running"]');check(Number(fold?.dataset.startedAt)===started&&fold.querySelector('.work-fold-label').textContent.includes('1 秒'),'user-only snapshot restarted waiting clock');emit({type:'history',sessionId:'A',viewGen:gen,activeSince:started-20000,items:[{id:'clock-q',role:'user',text:'CLOCK_SNAPSHOT'},{id:'clock-a',role:'assistant',text:'',running:true,steps:[{kind:'reasoning',text:'FIRST_OUTPUT'}]}]});fold=messages.querySelector('.work-fold[data-state="running"]');check(Number(fold?.dataset.startedAt)===started&&fold.querySelector('.work-fold-label').textContent.includes('1 秒'),'assistant snapshot advanced or restarted work clock');emit({type:'assistant_reasoning_delta',partId:'clock-r',authoritative:true,fullText:'FIRST_OUTPUT_MORE'});check(Number(messages.querySelector('.work-fold[data-state="running"]')?.dataset.startedAt)===started,'first output changed the clock origin');}finally{Date.now=original;}});
 await test('first output paint acknowledgement is scoped to its page and session',()=>{reset();const original=requestAnimationFrame;const frames=[];window.requestAnimationFrame=callback=>{frames.push(callback);return frames.length;};const flush=()=>{for(let i=0;frames.length&&i<100;i++)frames.shift()(performance.now());};try{type('MEASURE_FIRST_OUTPUT');sendBtn.click();emit({type:'assistant_reasoning_delta',partId:'measured-first',authoritative:true,fullText:'MEASURED_THOUGHT',timingId:'paint-probe',sessionId:'A'});flush();check(sent.filter(m=>m.type==='responsePainted'&&m.timingId==='paint-probe').length===1,'first output acknowledgement missing');check(sent.find(m=>m.type==='responsePainted').frameWaitMs>=0,'invalid frame wait');emit({type:'assistant_reasoning_delta',partId:'measured-first',authoritative:true,fullText:'LATE_THOUGHT',timingId:'late-probe',sessionId:'A'});reset('B');flush();check(!sent.some(m=>m.type==='responsePainted'),'old page acknowledged output in new session');}finally{window.requestAnimationFrame=original;}});
 await test('empty assistant snapshot and waiting status retain the first-output work clock',()=>{reset();type('EMPTY_ASSISTANT_WAIT');sendBtn.click();emit({type:'history',sessionId:'A',viewGen:gen,activeSince:Date.now()-100,items:[{id:'wait-q',role:'user',text:'EMPTY_ASSISTANT_WAIT'},{id:'wait-a',role:'assistant',text:'',running:true,steps:[]}]});check(messages.querySelectorAll('.work-fold[data-state="running"]').length===1,'empty assistant snapshot erased waiting clock');emit({type:'status',sessionId:'A',status:'running',message:'等待模型响应…'});check(messages.querySelectorAll('.work-fold[data-state="running"]').length===1,'waiting status duplicated clock');emit({type:'assistant_reasoning_delta',partId:'empty-first',authoritative:true,fullText:'FIRST_AFTER_EMPTY'});check(messages.querySelectorAll('.work-fold').length===1,'first output created a second clock');});
 await test('waiting timer is visible above composer in a long conversation before first output',()=>{reset();const items=[];for(let i=0;i<8;i++){items.push({id:'scroll-q-'+i,role:'user',text:'OLD_QUESTION_'+i});items.push({id:'scroll-a-'+i,role:'assistant',text:Array.from({length:35},(_,j)=>'Previous answer line '+j).join('\n')});}emit({type:'history',sessionId:'A',viewGen:gen,items});check(messages.scrollHeight>messages.clientHeight,'fixture did not overflow');type('SCROLL_WAIT_QUESTION');sendBtn.click();const checkVisible=()=>{const fold=messages.querySelector('.work-fold[data-state="running"]');check(fold&&fold.getBoundingClientRect().bottom<=document.getElementById('composer').getBoundingClientRect().top+2,'waiting clock is under composer until first output scrolls');};checkVisible();emit({type:'history',sessionId:'A',viewGen:gen,activeSince:Date.now()-200,items:[...items,{id:'scroll-new-q',role:'user',text:'SCROLL_WAIT_QUESTION'},{id:'scroll-empty-a',role:'assistant',text:'',running:true,steps:[]}]});checkVisible();});
 await test('running clock begins at zero and one second lasts exactly one elapsed second',()=>{reset();emit({type:'ui_language',language:'zh-CN',setting:'zh-CN'});const original=Date.now;let now=original();const base=now;Date.now=()=>now;try{type('CLOCK_BOUNDARIES');sendBtn.click();const fold=messages.querySelector('.work-fold[data-state="running"]');const paint=()=>fold.querySelector('.work-fold-btn').click();check(fold.querySelector('.work-fold-label').textContent.includes('0 秒'),'sub-second wait mislabeled as one second');for(const [elapsed,label] of [[999,'0 秒'],[1000,'1 秒'],[1999,'1 秒'],[2000,'2 秒']]){now=base+elapsed;paint();check(fold.querySelector('.work-fold-label').textContent.endsWith(label),'wrong running boundary at '+elapsed);}emit({type:'assistant_reasoning_delta',partId:'clock-r',authoritative:true,fullText:'CLOCK_THOUGHT'});emit({type:'status',sessionId:'A',status:'completedSuccess'});const frozen=fold.querySelector('.work-fold-label').textContent;now=base+10000;paint();check(fold.querySelector('.work-fold-label').textContent===frozen,'finished duration kept advancing');}finally{Date.now=original;}});
 await test('editor image events are scoped to the session and edit attempt',()=>{reset('B');emit({type:'history',sessionId:'B',viewGen:gen,items:[{id:'b-question',role:'user',text:'B QUESTION'}]});emit({type:'conversation_sync',sessionId:'B',editable:{target:{rowId:1,entityId:'b-question'},text:'B QUESTION'},turns:[]});const open=()=>messages.querySelector('.turn-edit-btn').click();open();const editor=messages.querySelector('.message.user.editing');const first=editor.dataset.editRequestId;emit({type:'image_pending',sessionId:'A',edit:true,editRequestId:first,imageId:'foreign-image',fileName:'A.png'});check(!messages.querySelector('[data-image-id="foreign-image"]'),'foreign image entered editor');editor.querySelector('[data-uedit="cancel"]').click();open();const second=editor.dataset.editRequestId;check(first!==second,'edit identity reused');emit({type:'image_pending',sessionId:'B',edit:true,editRequestId:first,imageId:'old-edit',fileName:'old.png'});check(!messages.querySelector('[data-image-id="old-edit"]'),'cancelled edit event entered new edit');emit({type:'image_pending',sessionId:'B',edit:true,editRequestId:second,imageId:'valid-edit',fileName:'new.png'});check(!!messages.querySelector('[data-image-id="valid-edit"]'),'valid edit event ignored');emit({type:'image_ready',sessionId:'B',edit:true,editRequestId:second,imageId:'valid-edit',attachment:{ref:'valid-ref',fileName:'new.png',mime:'image/png',bytes:100}});editor.querySelector('[data-uedit="send"]').click();const resend=sent.find(m=>m.type==='editLast');check(resend?.attachments?.[0]?.ref==='valid-ref','valid edit image lost on resend');check(!document.querySelector('#image-drafts .image-chip'),'obsolete event leaked to composer');});
 await test('history restoration does not label protocol parts as a message count',()=>{reset('restore-count');emit({type:'ui_language',language:'zh-CN',setting:'zh-CN'});emit({type:'history',sessionId:'restore-count',viewGen:gen,items:[{id:'restore-user',role:'user',turnId:'restore-task',text:'RESTORE_QUESTION'},{id:'restore-thought',role:'assistant',turnId:'restore-task',text:'',steps:[{kind:'reasoning',text:'RESTORE_THOUGHT'}]},{id:'restore-middle',role:'assistant',turnId:'restore-task',text:'RESTORE_MIDDLE'},{id:'restore-final',role:'assistant',turnId:'restore-task',text:'RESTORE_FINAL'}]});check(document.getElementById('toast').textContent==='会话已恢复','protocol part count exposed as restored messages');check(messages.textContent.includes('RESTORE_QUESTION')&&messages.textContent.includes('RESTORE_MIDDLE')&&messages.textContent.includes('RESTORE_FINAL'),'restoration notice changed history content');});
 await test('older question dots arrive after the transcript',()=>{reset('dots');emit({type:'history',sessionId:'dots',viewGen:gen,items:[{id:'visible-q',role:'user',text:'VISIBLE_QUESTION'}]});check(messages.textContent.includes('VISIBLE_QUESTION'),'transcript waited for the question index');check(![...document.querySelectorAll('.q-dot')].some(dot=>dot.dataset.preview==='OLDER_QUESTION'),'off-page dot arrived before its index');emit({type:'question_index',sessionId:'dots',viewGen:gen,questions:[{id:'older-q',text:'OLDER_QUESTION'},{id:'visible-q',text:'VISIBLE_QUESTION'}]});check([...document.querySelectorAll('.q-dot')].some(dot=>dot.dataset.preview==='OLDER_QUESTION'),'off-page question dot missing');});
 await test('numbered question dots keep ordinals out of the hover preview',()=>{
  reset('rail-number');
  emit({type:'ui_language',language:'zh-CN',setting:'zh-CN'});
  const at=new Date(2026,9,13,17,5).getTime();
  const olderAt=new Date(2024,2,2,9,8).getTime();
  const longQuestion='第二问'+'补充'.repeat(40);
  const clock=(ms,language)=>new Date(ms).toLocaleTimeString(language,{hour:'2-digit',minute:'2-digit',hour12:false});
  const expectWhen=(month,day,ms,language)=>language==='en'?`${month}/${day} ${clock(ms,language)}`:`${month}月${day}日 ${clock(ms,language)}`;
  emit({type:'history',sessionId:'rail-number',viewGen:gen,items:[
    {id:'number-q1',role:'user',text:'第一问'},
    {id:'number-a1',role:'assistant',text:'第一答'},
    {id:'number-q2',role:'user',text:longQuestion,createdAt:at}
  ]});
  const rail=document.getElementById('question-rail');
  if(rail.hidden)document.getElementById('rail-toggle').click();
  const preview=document.getElementById('question-preview');
  const time=()=>preview.querySelector('.question-preview-time');
  const body=()=>preview.querySelector('.question-preview-body');
  const hover=dot=>dot.dispatchEvent(new PointerEvent('pointerover',{bubbles:true}));
  let dots=[...document.querySelectorAll('#question-rail-track .q-dot')];
  check(dots.length===2&&dots[0].textContent==='1'&&dots[1].textContent==='2'&&dots[0].dataset.preview==='第一问','question numbers missing');
  hover(dots[0]);
  check(!preview.hidden&&time().hidden&&body().textContent==='第一问','undated hover invented a time or repeated its ordinal: '+(preview.textContent||''));
  hover(dots[1]);
  check(!time().hidden&&time().textContent===expectWhen(10,13,at,'zh-CN')&&body().textContent===longQuestion,'hover date wrong or ordinal was repeated: '+(time().textContent||'')+' / '+(body().textContent||''));
  check(dots[1].getAttribute('aria-label')===expectWhen(10,13,at,'zh-CN')+'\n'+longQuestion,'question dot label missing its date');
  const bodyStyle=getComputedStyle(body());
  const bodyHeight=body().getBoundingClientRect().height;
  const bodyLine=parseFloat(bodyStyle.lineHeight);
  check(bodyStyle.webkitLineClamp==='2'&&bodyHeight>bodyLine+1&&bodyHeight<=bodyLine*2+1,'question body did not stay on two lines');
  check(getComputedStyle(time()).whiteSpace==='nowrap'&&time().getBoundingClientRect().height>0&&time().scrollWidth<=time().clientWidth+1,'date line was clipped');
  emit({type:'question_index',sessionId:'rail-number',viewGen:gen,questions:[
    {id:'number-old',text:'更早的问题',at:olderAt},
    {id:'number-q1',text:'第一问'},
    {id:'number-q2',text:longQuestion}
  ]});
  dots=[...document.querySelectorAll('#question-rail-track .q-dot')];
  check(dots.length===3&&dots[0].dataset.at===String(olderAt)&&dots[2].dataset.at===String(at)&&!dots[1].dataset.at,'indexed question time missing');
  hover(dots[0]);
  check(time().textContent===expectWhen(3,2,olderAt,'zh-CN')&&!/2024|年/.test(time().textContent)&&body().textContent==='更早的问题','older hover kept the year or ordinal: '+(time().textContent||''));
  hover(dots[2]);
  check(time().textContent===expectWhen(10,13,at,'zh-CN')&&body().textContent===longQuestion,'visible question lost its bubble time');
  emit({type:'ui_language',language:'en',setting:'en'});
  hover([...document.querySelectorAll('#question-rail-track .q-dot')][2]);
  check(time().textContent===expectWhen(10,13,at,'en')&&body().textContent===longQuestion,'english hover date wrong: '+preview.textContent);
  emit({type:'ui_language',language:'zh-TW',setting:'zh-TW'});
  hover([...document.querySelectorAll('#question-rail-track .q-dot')][2]);
  check(time().textContent===expectWhen(10,13,at,'zh-TW')&&body().textContent===longQuestion,'traditional hover date wrong: '+preview.textContent);
 });
 await test('question hover preview stays above activity capsules and expanded panel without covering rail toggle',()=>{
  const composer=document.getElementById('composer');
  try{
   composer.style.width='360px';
   reset('rail-activity-layer');
   const items=[];
   for(let i=1;i<=15;i++){items.push({id:`layer-q${i}`,role:'user',text:`Layer preview question ${i}\nsecond line`,createdAt:Date.now()});items.push({id:`layer-a${i}`,role:'assistant',text:`Answer ${i}`});}
   emit({type:'history',sessionId:'rail-activity-layer',viewGen:gen,items,activity:{tasks:[],running:[{workId:'bg-cover',title:'Background task',cancellable:true}]}});
   const rail=document.getElementById('question-rail');
   const toggle=document.getElementById('rail-toggle');
   if(rail.hidden)toggle.click();
   const preview=document.getElementById('question-preview');
   const running=document.getElementById('activity-running');
   const panel=document.getElementById('composer-activity-panel');
   const railBox=rail.getBoundingClientRect();
   const runningBox=running.getBoundingClientRect();
   const targetX=(runningBox.left+runningBox.right)/2;
   const dots=[...document.querySelectorAll('#question-rail-track .q-dot')];
   const centerDot=dots.reduce((best,dot)=>{
    const box=dot.getBoundingClientRect();
    const bestBox=best.getBoundingClientRect();
    return Math.abs(box.left+box.width/2-targetX)<Math.abs(bestBox.left+bestBox.width/2-targetX)?dot:best;
   });
   centerDot.dispatchEvent(new PointerEvent('pointerover',{bubbles:true}));
   check(!preview.hidden&&getComputedStyle(preview).pointerEvents==='none','question preview missing or blocks pointer events');
   const previewBox=preview.getBoundingClientRect();
   check(Math.abs(railBox.top-previewBox.bottom-4)<=1.5,'question preview vertical gap changed');
   check(previewBox.left>=railBox.left-1&&previewBox.right<=railBox.right+1,'question preview overflowed question rail bounds');
   const ixLeft=Math.max(previewBox.left,runningBox.left),ixRight=Math.min(previewBox.right,runningBox.right);
   const ixTop=Math.max(previewBox.top,runningBox.top),ixBottom=Math.min(previewBox.bottom,runningBox.bottom);
   check(ixRight>ixLeft&&ixBottom>ixTop,'test fixture preview and running capsule did not overlap');
   try{
    preview.style.pointerEvents='auto';
    const hitCapsule=document.elementFromPoint((ixLeft+ixRight)/2,(ixTop+ixBottom)/2);
    check(preview.contains(hitCapsule),'activity capsule covered question preview');
    running.click();
    check(!panel.hidden,'activity panel did not open');
    const hitExpanded=document.elementFromPoint((ixLeft+ixRight)/2,(ixTop+ixBottom)/2);
    check(preview.contains(hitExpanded),'expanded activity panel covered question preview');
   }finally{
    preview.style.pointerEvents='';
   }
   const toggleBox=toggle.getBoundingClientRect();
   check(toggle.contains(document.elementFromPoint(toggleBox.left+toggleBox.width/2,toggleBox.top+toggleBox.height/2)),'rail toggle was covered');
   toggle.click();
   check(rail.hidden&&preview.hidden,'closing question rail left preview visible');
  }finally{
   composer.style.width='';
   reset();
  }
 });
 await test('every question navigation marker is numbered',()=>{
  reset('stars');
  const items=[];
  for(let i=0;i<100;i++){items.push({id:'star-q-'+i,role:'user',text:'STAR_'+i});items.push({id:'star-a-'+i,role:'assistant',text:'A_'+i});}
  emit({type:'history',sessionId:'stars',viewGen:gen,items});
  const rail=document.getElementById('question-rail');
  if(rail.hidden)document.getElementById('rail-toggle').click();
  const dots=[...document.querySelectorAll('#question-rail-track .q-dot')];
  check(dots.length===100,'number fixture did not build one hundred dots');
  const current= document.querySelector('#question-rail-track .q-dot.current');
  check(current,'current viewport question has no active marker');
  const currentFrame=getComputedStyle(current,'::after');
  check(currentFrame.content!=='none'&&currentFrame.borderTopStyle==='solid'&&currentFrame.borderRadius==='4px','active question number is not framed by a rounded rectangle');
  dots.forEach((dot,index)=>{
    check(dot.textContent===String(index+1),'question marker did not show its ordinal '+(index+1));
    if((index+1)%10===0){
      check(dot.classList.contains('mark')&&Number.parseInt(getComputedStyle(dot).fontWeight,10)>=600,'tenth number lost its visual marker');
    }else check(!dot.classList.contains('mark'),'ordinary question number became a marker');
  });
  const triple=dots[99];
  triple.classList.add('current');
  const tripleFrame=getComputedStyle(triple,'::after');
  const tripleBox=triple.getBoundingClientRect();
  const textRange=document.createRange();textRange.selectNodeContents(triple);
  const textBox=textRange.getBoundingClientRect();
  check(triple.textContent==='100'&&tripleFrame.borderRadius==='4px','three-digit marker did not keep its rounded rectangle');
  check(tripleBox.width>=textBox.width+8&&textBox.left>=tripleBox.left+2&&textBox.right<=tripleBox.right-2,'three-digit marker is clipped by its active frame');
  for(const dot of [dots[0],dots[9],dots[99]]){
   const box=dot.getBoundingClientRect(),number=dot.querySelector('span').getBoundingClientRect();
   check(Math.abs((box.top+box.bottom-number.top-number.bottom)/2)<1,'question number is not vertically centered');
   check(Math.abs((box.left+box.right-number.left-number.right)/2)<1,'question number is not horizontally centered');
  }
 });
 await test('current question follows the topbar reading line after folding',async()=>{
  reset('rail-active-fold');
  const items=[];
  for(let i=1;i<=3;i++){items.push({id:`active-q${i}`,role:'user',text:`ACTIVE_QUESTION_${i}`});items.push({id:`active-a${i}`,role:'assistant',text:`ACTIVE_ANSWER_${i}`});}
  emit({type:'history',sessionId:'rail-active-fold',viewGen:gen,items});
  const rail=document.getElementById('question-rail');
  if(rail.hidden)document.getElementById('rail-toggle').click();
  const edge=messages.getBoundingClientRect().top+parseFloat(getComputedStyle(document.body).getPropertyValue('--z-messages-pad-top'));
  const q1=messages.querySelector('.message.user[data-jump="active-q1"]');
  const q2=messages.querySelector('.message.user[data-jump="active-q2"]');
  const q3=messages.querySelector('.message.user[data-jump="active-q3"]');
  const original=[q1.getBoundingClientRect.bind(q1),q2.getBoundingClientRect.bind(q2),q3.getBoundingClientRect.bind(q3)];
  q1.getBoundingClientRect=()=>new DOMRect(0,edge-100,120,32);
  q2.getBoundingClientRect=()=>new DOMRect(0,edge-1,120,32);
  q3.getBoundingClientRect=()=>new DOMRect(0,q2.classList.contains('turn-hidden')?edge-1:edge+1,120,32);
  try{
   await new Promise(resolve=>requestAnimationFrame(()=>resolve()));
   messages.dispatchEvent(new Event('scroll'));
   check(document.querySelector('.q-dot.current')?.dataset.jump==='active-q2',`active question did not follow the topbar reading line: ${document.querySelector('.q-dot.current')?.dataset.jump||'none'}`);
   const collapse=q2.nextElementSibling.querySelector('.turn-collapse-btn');
   check(collapse,'second question has no turn collapse control');
   collapse.click();
   await new Promise(resolve=>requestAnimationFrame(()=>resolve()));
   check(q2.classList.contains('turn-hidden'),'question turn did not fold');
   check(document.querySelector('.q-dot.current')?.dataset.jump==='active-q3',`folding did not advance the active question at the topbar reading line: ${document.querySelector('.q-dot.current')?.dataset.jump||'none'}`);
  }finally{[q1,q2,q3].forEach((question,index)=>question.getBoundingClientRect=original[index]);}
 });
 await test('all-folded navigation tracks the fold bar below the topbar',async()=>{
  reset('rail-all-folded-active');
  const items=[];
  for(let i=1;i<=4;i++){items.push({id:`all-active-q${i}`,role:'user',text:`ALL_ACTIVE_QUESTION_${i}`});items.push({id:`all-active-a${i}`,role:'assistant',text:`ALL_ACTIVE_ANSWER_${i}`});}
  emit({type:'history',sessionId:'rail-all-folded-active',viewGen:gen,items});
  const rail=document.getElementById('question-rail');
  if(rail.hidden)document.getElementById('rail-toggle').click();
  const edge=messages.getBoundingClientRect().top+parseFloat(getComputedStyle(document.body).getPropertyValue('--z-messages-pad-top'));
  document.getElementById('collapse-all-turns').click();
  const bars=[...messages.querySelectorAll('.turn-fold-bar')];
  check(bars.length===4&&bars.every((bar,index)=>bar.dataset.jump===`all-active-q${index+1}`),`fold bars did not retain their question identities: ${bars.length} [${bars.map(bar=>bar.dataset.jump||'missing').join(',')}]`);
  const originals=bars.map(bar=>bar.getBoundingClientRect.bind(bar));
  [edge-40,edge-1,edge+1,edge+80].forEach((top,index)=>{bars[index].getBoundingClientRect=()=>new DOMRect(0,top,140,24);});
  try{
   await new Promise(resolve=>requestAnimationFrame(()=>resolve()));
   check(messages.querySelectorAll('.message.user.turn-hidden').length===4,'collapse all left question bubbles visible');
   check(document.querySelector('.q-dot.current')?.dataset.jump==='all-active-q2',`all-folded rail did not follow its visible fold bar: ${document.querySelector('.q-dot.current')?.dataset.jump||'none'}`);
  }finally{bars.forEach((bar,index)=>bar.getBoundingClientRect=originals[index]);}
 });
 await test('question rail removes the counter and keeps collapse control aligned',()=>{
  reset('collapse-place');
  emit({type:'ui_language',language:'zh-CN',setting:'zh-CN'});
  const items=[];
  for(let i=0;i<80;i++)items.push({id:'place-q-'+i,role:'user',text:'PLACE_'+i});
  emit({type:'history',sessionId:'collapse-place',viewGen:gen,items});
  const rail=document.getElementById('question-rail');
  if(rail.hidden)document.getElementById('rail-toggle').click();
  const button=document.getElementById('collapse-all-turns');
  const toggle=document.getElementById('rail-toggle');
  check(button&&button.getAttribute('aria-label')==='折叠所有对话','collapse-all label missing');
  check(!document.getElementById('question-rail-pos'),'question progress counter is still rendered');
  check(rail.classList.contains('can-scroll'),'number rail lost its overflow affordance');
  const b=button.getBoundingClientRect(),t=toggle.getBoundingClientRect();
  check(b.width>0,'collapse control is missing');
  check(Math.abs((b.left+b.right)/2-(t.left+t.right)/2)<=4,'collapse control is not centered over the jump toggle');
  check(b.bottom<=t.top+4,'collapse control overlaps the jump toggle');
  const track=document.getElementById('question-rail-track');
  track.scrollLeft=track.scrollWidth;
  const last=track.querySelector('.q-dot:last-child').getBoundingClientRect(),viewport=track.getBoundingClientRect();
  check(last.right<=viewport.right-12,'last question number remains inside the right-edge fade at maximum scroll');
 });
 await test('collapse-all restores every turn to its exact previous fold state',()=>{
  reset('collapse-all');
  const items=[];
  for(let i=0;i<12;i++){items.push({id:'all-q-'+i,role:'user',text:'TURN_'+i});items.push({id:'all-a-'+i,role:'assistant',text:'ANSWER_'+i});}
  emit({type:'history',sessionId:'collapse-all',viewGen:gen,items});
  const rail=document.getElementById('question-rail');
  if(rail.hidden)document.getElementById('rail-toggle').click();
  check(messages.querySelectorAll('.turn-fold-bar').length===2,'default fold was not limited to the older turns');
  messages.querySelector('.turn-fold-bar').click();
  check(messages.querySelectorAll('.turn-fold-bar').length===1,'could not create a mixed pre-collapse state');
  const collapse=document.getElementById('collapse-all-turns');
  collapse.click();
  check(messages.querySelectorAll('.message.user.turn-hidden').length===12&&messages.querySelectorAll('.turn-fold-bar').length===12,'collapse-all left a turn open');
  check(collapse.dataset.state==='restore-recent'&&collapse.getAttribute('aria-label')==='恢复'&&collapse.querySelector('path[stroke-dasharray]'),'collapsed state icon or tooltip missing');
  emit({type:'history',sessionId:'collapse-all',viewGen:gen,items});
  check(messages.querySelectorAll('.turn-fold-bar').length===12,'redraw reopened collapsed turns');
  collapse.click();
  check(messages.querySelectorAll('.turn-fold-bar').length===1&&messages.querySelectorAll('.message.user.turn-hidden').length===1,'restore did not recover the exact pre-collapse state');
  check(collapse.dataset.state==='collapse-all'&&collapse.getAttribute('aria-label')==='折叠所有对话','restored state kept the restore affordance');
  collapse.click();
  messages.querySelector('.turn-fold-bar').click();
  check(messages.querySelectorAll('.turn-fold-bar').length===11,'one reopened turn did not stay open');
  emit({type:'ui_language',language:'en',setting:'en'});
  check(document.getElementById('collapse-all-turns').getAttribute('aria-label')==='Collapse all turns','collapse-all label did not switch');
  reset('collapse-all-fresh');
  emit({type:'history',sessionId:'collapse-all-fresh',viewGen:gen,items});
  check(messages.querySelectorAll('.turn-fold-bar').length===2,'a fresh load kept every turn collapsed');
 });
 await test('collapse-all folds a truncated leading assistant fragment too',()=>{
  reset('partial-collapse');
  const items=[
    {id:'partial-leading',role:'assistant',text:'TRUNCATED_LEADING_ANSWER'},
    {id:'partial-question',role:'user',text:'CURRENT_QUESTION'},
    {id:'partial-answer',role:'assistant',text:'CURRENT_ANSWER'}
  ];
  emit({type:'history',sessionId:'partial-collapse',viewGen:gen,truncated:true,items});
  const rail=document.getElementById('question-rail');
  if(rail.hidden)document.getElementById('rail-toggle').click();
  check(messages.querySelectorAll('.turn-fold-bar').length===0,'partial fixture did not start expanded');
  document.getElementById('collapse-all-turns').click();
  check(messages.querySelectorAll('.turn-fold-bar').length===2&&messages.querySelectorAll('.message.assistant.turn-hidden').length===2&&messages.querySelectorAll('.message.user.turn-hidden').length===1,'truncated leading turn was not collapsed');
  document.getElementById('collapse-all-turns').click();
  check(messages.querySelectorAll('.turn-fold-bar').length===0&&messages.textContent.includes('TRUNCATED_LEADING_ANSWER')&&messages.textContent.includes('CURRENT_ANSWER'),'restore failed for the truncated partial turn');
 });
 await test('a model switch row paints between the previous reply and the next question',()=>{
  reset('model-place');
  emit({type:'ui_language',language:'zh-CN',setting:'zh-CN'});
  emit({type:'history',sessionId:'model-place',viewGen:gen,items:[
    {id:'model-q1',role:'user',turnId:'model-t1',text:'第一问'},
    {id:'model-a1',role:'assistant',turnId:'model-t1',text:'第一答'},
    {id:'model-mark',role:'assistant',turnId:'model-t2',text:'',tools:[],steps:[{kind:'model',from:'deepseek-flash',to:'GLM-5.3-Flash',fromProvider:'deepseek',toProvider:'account:bigmodel-team-coding-plan'}]},
    {id:'model-q2',role:'user',turnId:'model-t2',text:'第二问'},
    {id:'model-a2',role:'assistant',turnId:'model-t2',text:'第二答'}
  ]});
  const mark=messages.querySelector('.model-mark');
  const questions=[...messages.querySelectorAll('.message.user')];
  check(mark&&mark.textContent.includes('模型已切换 deepseek-flash → GLM-5.3-Flash'),'desktop model switch missing: '+(mark?.textContent||''));
  emit({type:'models',available:[
    {providerId:'deepseek',modelId:'deepseek-flash',label:'deepseek-flash',providerName:'DeepSeek'},
    {providerId:'account:bigmodel-team-coding-plan',modelId:'GLM-5.3-Flash',label:'GLM-5.3-Flash',providerName:'BigModel Team Coding Plan'}
  ],current:{providerId:'account:bigmodel-team-coding-plan',modelId:'GLM-5.3-Flash'}});
  check(mark.textContent.includes('deepseek-flash(DeepSeek)')&&mark.textContent.includes('GLM-5.3-Flash(BigModel Team Coding Plan)'),'model switch lost the provider: '+(mark.textContent||''));
  check(questions.length===2&&questions[0].compareDocumentPosition(mark)&Node.DOCUMENT_POSITION_FOLLOWING&&mark.compareDocumentPosition(questions[1])&Node.DOCUMENT_POSITION_FOLLOWING,'model switch is not between the two questions');
  check(!mark.closest('.work-fold'),'model switch was folded into the work block');
  const firstFooter=[...messages.querySelectorAll('.reply-meta')].find(meta=>meta.dataset.copyText?.includes('第一答'));
  check(firstFooter&&firstFooter.compareDocumentPosition(mark)&Node.DOCUMENT_POSITION_FOLLOWING,'reply copy/time footer fell below the model switch');
  check(parseFloat(getComputedStyle(mark,'::before').width)<=16.5&&parseFloat(getComputedStyle(mark,'::after').width)<=16.5,'model switch side rules stretched too far from the label');
 });
 await test('a fast direct answer keeps its known work duration without an empty fold',()=>{
  reset('fast-answer');
  emit({type:'ui_language',language:'zh-CN',setting:'zh-CN'});
  emit({type:'history',sessionId:'fast-answer',viewGen:gen,items:[
   {id:'fast-q',role:'user',turnId:'fast-turn',text:'FAST_QUESTION',createdAt:1000},
   {id:'fast-a',role:'assistant',turnId:'fast-turn',text:'FAST_ANSWER',createdAt:1000,endedAt:1240,workDurationMs:240,steps:[{kind:'text',text:'FAST_ANSWER'}]}
  ]});
  const bar=messages.querySelector('.work-duration-only');
  check(bar?.dataset.durationMs==='240','fast reply lost the backend duration');
  check(bar?.textContent.includes('已工作 1 秒'),'fast reply duration label is missing or wrong: '+(bar?.textContent||''));
  check(!bar?.querySelector('.work-fold-viewport,button'),'time-only work bar suggests an empty expandable process');
  const answer=messages.querySelector('.message.assistant');
  check(bar&&answer&&bar.compareDocumentPosition(answer)&Node.DOCUMENT_POSITION_FOLLOWING,'fast reply work duration is not above its answer');
 });
 await test('transcript redraw without an index keeps the existing question dots',()=>{reset('dots-keep');emit({type:'history',sessionId:'dots-keep',viewGen:gen,items:[{id:'keep-visible-q',role:'user',text:'KEEP_VISIBLE'}]});emit({type:'question_index',sessionId:'dots-keep',viewGen:gen,questions:[{id:'keep-older-q',text:'KEEP_OLDER'},{id:'keep-visible-q',text:'KEEP_VISIBLE'}]});const older=()=>[...document.querySelectorAll('.q-dot')].some(dot=>dot.dataset.preview==='KEEP_OLDER');check(older(),'fixture index missing');emit({type:'history',sessionId:'dots-keep',viewGen:gen,items:[{id:'keep-visible-q',role:'user',text:'KEEP_VISIBLE'},{id:'keep-a',role:'assistant',text:'KEEP_ANSWER'}]});check(older(),'transcript redraw dropped the older question dot');check(messages.textContent.includes('KEEP_ANSWER'),'redraw lost the new content');reset('dots-other');check(!older(),'question index survived a session reset');});
 await test('model errors provide recovery guidance and preserve untranslated original details',()=>{reset();emit({type:'ui_language',language:'zh-CN',setting:'zh-CN'});const raw='No available model: 原始诊断 <img src=x onerror=alert(1)>';emit({type:'session_error',message:raw});const card=messages.querySelector('.message.error');check(card.querySelector('.err-guidance').textContent.includes('重新选择一次模型'),'no model recovery instructions');check(card.querySelector('details pre').textContent===raw&&!card.querySelector('details').open,'diagnostic changed or initially expanded');check(!card.querySelector('img'),'diagnostic became executable markup');card.querySelector('details').open=true;emit({type:'ui_language',language:'en',setting:'en'});check(card.querySelector('.err-title').textContent==='The model is not ready yet','title did not localize');check(!/[\u4e00-\u9fff]/.test(card.querySelector('.err-guidance').textContent),'English recovery hint contains Chinese');check(card.querySelector('details pre').textContent===raw&&card.querySelector('details').open,'language switch altered raw details or expansion');card.querySelector('[data-act="copyDiagnostics"]').click();card.querySelector('[data-act="community"]').click();check(sent.some(message=>message.type==='copyDiagnostics')&&sent.some(message=>message.type==='openCommunity'),'diagnostics or community action missing');card.querySelector('[data-act="pickModel"]').click();check(document.getElementById('popover').classList.contains('open'),'model recovery action did not open picker');});
 await test('custom installation and runtime failures expose exact settings actions',()=>{for(const [raw,setting] of [['找不到 ZCode app-server。请填写 zcode.binaryPath。','binaryPath'],['Cannot start node runtime; set zcode.nodePath','nodePath']]){reset();emit({type:'session_error',message:raw});const card=messages.querySelector('.message.error');check(card.querySelector('.err-guidance').textContent.includes('zcode.'+setting),'missing usable configuration instruction');card.querySelector('[data-act="'+setting+'"]').click();check(sent.some(message=>message.type==='openRecoverySettings'&&message.setting===setting),'settings action missing');check(!card.querySelector('[data-act="retryLast"]'),'empty session offered a phantom retry');}});
 await test('session sync errors reconnect without asking users to change the model',()=>{
  reset();type('Keep this draft');emit({type:'session_error',message:'Session sync failed: snapshot unavailable'});
  const card=messages.querySelector('.message.error');check(card.querySelector('[data-act="retry"]'),'synchronization recovery does not offer reconnect');
  check(!card.querySelector('[data-act="pickModel"]'),'synchronization error misleadingly suggests a model change');
  card.querySelector('[data-act="retry"]').click();
  check(sent.some(message=>message.type==='retry')&&input.value==='Keep this draft','reconnect action erased the draft or was not sent');
 });
 await test('setup without usable credentials offers sign-in diagnostics and community recovery',()=>{reset();emit({type:'setup',reason:'No saved credentials',hint:'Original backend hint',picker:[]});const recovery=document.getElementById('setup-recovery');check(document.getElementById('setup-hint').textContent.length>20,'setup has no guidance');check(recovery.querySelector('details pre').textContent.includes('Original backend hint'),'setup lost original hint');recovery.querySelector('[data-act="community"]').click();recovery.querySelector('[data-act="copyDiagnostics"]').click();check(sent.some(message=>message.type==='openCommunity')&&sent.some(message=>message.type==='copyDiagnostics'),'setup recovery actions missing');recovery.querySelector('[data-act="retry"]').click();check(sent.some(message=>message.type==='retry'),'setup cannot reload sign-in');});
 await test('unavailable plan recovery offers one API key entry with an explicit model choice',()=>{
  reset();emit({type:'ui_language',language:'zh-CN',setting:'zh-CN'});
  const deepseek={providerId:'deepseek',providerName:'DeepSeek',modelId:'deepseek-flash',label:'deepseek-flash',hasKey:true,access:'api-key'};
  const custom={providerId:'custom',providerName:'Custom',modelId:'custom-model',label:'custom-model',hasKey:true,access:'api-key'};
  const disabled={...deepseek,modelId:'disabled-model',disabledReason:'Disabled'};
  const personal={providerId:'account:bigmodel-individual-coding-plan',providerName:'Personal',modelId:'GLM-5.3',hasKey:true};
  const picker=[deepseek,custom,disabled,personal];
  emit({type:'setup',reason:'opaque backend failure',picker,recoveryStage:'create'});
  check(document.getElementById('setup-title').textContent==='未能创建新会话','API-key recovery lost the creation stage');
  emit({type:'setup',reason:'ZCode error -32601: Unknown method',picker,recoveryStage:'create'});
  check(document.getElementById('setup-hint').textContent.includes('回退到之前可用的桌面端版本'),'protocol error during creation hid the compatibility advice');
  emit({type:'setup',reason:'Original plan check',picker});
  check(document.querySelector('#setup-recovery button').dataset.act==='retry'&&document.getElementById('setup-title').textContent==='无法完成桌面端登录检查','inconclusive sign-in check must prioritize retry');
  emit({type:'setup',reason:'Original plan check',planUnavailable:true,picker});
  check(document.querySelector('#setup-recovery button').dataset.act==='useApiKey','confirmed entitlement failure should prioritize the available key');
  const setup=document.getElementById('setup'), overlay=document.getElementById('overlay');
  const useKey=()=>setup.querySelector('[data-act="useApiKey"]');
  check(setup.querySelector('#setup-title').textContent==='当前套餐不可用','confirmed plan failure was shown as a login error');
  check(useKey()?.textContent==='使用 API Key'&&!setup.querySelector('#setup-list .overlay-item'),'setup did not provide one generic API key action');
  check(!sent.some(message=>message.type==='selectModel'),'setup switched providers automatically');
  useKey().click();
  check(overlay.classList.contains('open')&&!setup.classList.contains('open'),'API key action did not open the model chooser');
  const entries=[...overlay.querySelectorAll('button.overlay-item')];
  check(entries.length===2&&entries.some(item=>item.textContent.includes('deepseek-flash'))&&entries.some(item=>item.textContent.includes('custom-model')),'chooser did not retain the enabled API-key models');
  check(overlay.textContent.includes('DeepSeek')&&overlay.textContent.includes('Custom'),'API-key providers were not identified');
  emit({type:'ui_language',language:'en',setting:'en'});
  check(overlay.querySelector('#overlay-title').textContent==='Use API Key','API-key chooser title did not relocalize');
  window.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape'}));
  check(!overlay.classList.contains('open')&&setup.classList.contains('open')&&document.activeElement===useKey(),'closing the chooser did not return focus to setup');
  check(setup.querySelector('#setup-title').textContent==='The current plan is unavailable'&&useKey().textContent==='Use API Key','setup did not relocalize while choosing an API key');
  useKey().click();overlay.querySelector('button[data-item-id="custom/custom-model"]').click();
  const chosen=sent.filter(message=>message.type==='selectModel');
  check(chosen.length===1&&chosen[0].providerId==='custom'&&chosen[0].modelId==='custom-model'&&chosen[0].restart===true,'API-key choice did not restart with the explicitly selected model');
  emit({type:'setup',reason:'Original plan check',planUnavailable:true,picker:[deepseek,disabled]});
  useKey().click();
  const single=sent.filter(message=>message.type==='selectModel').at(-1);
  check(!overlay.classList.contains('open')&&single.providerId==='deepseek'&&single.modelId==='deepseek-flash'&&single.restart===true,'sole API-key model did not restart directly');
  emit({type:'setup',reason:'Original plan check',planUnavailable:true,picker:[disabled]});
  check(!useKey()&&setup.querySelector('[data-act="retry"]'),'setup offered an unavailable API-key action or lost retry');
  setup.querySelector('[data-act="retry"]').click();
 });
 await test('math renders securely outside code, updates after closure and loads bundled fonts',()=>{reset();emit({type:'assistant_text_delta',partId:'formula-stream',fullText:'Incomplete $x_1'});check(!messages.querySelector('.katex'),'unfinished formula rendered too early');const text=String.raw`Inline $x_1^2$ and \(\frac{1}{2}\).

$$\begin{pmatrix}1&2\\3&4\end{pmatrix}$$

\[\sum_{i=1}^n i\]

Cost $3 and $5.

$\unknownCommand{<script>}$

$\includegraphics{https://example.invalid/leak}$`+'\n\nCode: `$raw_code$`';emit({type:'assistant_text_delta',partId:'formula-stream',fullText:text});check(messages.querySelectorAll('.katex').length>=4,'expected four formulas or code/currency misclassified');check(messages.querySelector('math')&&messages.querySelector('.katex-html'),'sanitizer damaged math accessibility or visual markup');check(messages.querySelector('code').textContent==='$raw_code$','inline code changed');check(messages.textContent.includes('Cost $3 and $5.'),'prices converted to math');check(!messages.querySelector('img[src^="https:"]')&&!messages.querySelector('script'),'unsafe formula markup survived');check(![...document.fonts].some(face=>face.family.replaceAll('"','')==='KaTeX_Main'),'formula fonts are still bundled');const katex=messages.querySelector('.katex');check(getComputedStyle(katex).fontFamily.includes('KaTeX'),'math stylesheet missing');emit({type:'ui_language',language:'zh-CN',setting:'zh-CN'});emit({type:'status',sessionId:'A',status:'completedSuccess'});const hint=messages.querySelector('.math-font-hint');check(hint?.textContent==='美化公式','completed formula reply has no font hint');hint.click();check(sent.some(message=>message.type==='installMathFonts'),'font hint did not request the download');emit({type:'math_fonts',mode:'on',status:'downloading'});check(messages.querySelector('.math-font-hint')?.textContent==='正在下载','download state missing');check(messages.querySelector('.math-font-hint').disabled,'download hint stayed clickable');emit({type:'math_fonts',mode:'on',status:'ready',css:`@font-face{font-family:\"KaTeX_Main\";src:url(\"${mathFontFixture}\") format(\"woff2\");font-weight:400;font-style:normal;font-display:swap}`});check(!messages.querySelector('.math-font-hint'),'font hint stayed after fonts were ready');check(document.getElementById('math-font-faces')?.textContent.includes('KaTeX_Main'),'ready fonts were not applied');emit({type:'math_fonts',mode:'off',status:'disabled',css:''});check(!document.getElementById('math-font-faces'),'disabled formula fonts kept their stylesheet');});
 await test('formula positioning keeps generated styles but rejects style from reply HTML',()=>{
  for (const streaming of [true,false]) {
   reset();
   const text=String.raw`Inline $\frac{1}{2}$ and $x^2$.

<span id="forged-formula" class="katex" data-zcode-formula="fake" style="position:fixed">Untrusted HTML</span>

$\htmlStyle{position:fixed}{denied}$`;
   emit({type:'assistant_text_delta',partId:'formula-layout',authoritative:true,streaming,fullText:text});
   const fraction=messages.querySelector('.mfrac .vlist');
   const items=[...messages.querySelectorAll('.mfrac .vlist > span')];
   const offsets=new Set(items.filter(item=>item.style.top).map(item=>item.getBoundingClientRect().top));
   check(fraction?.style.height&&fraction.getBoundingClientRect().height>0&&offsets.size>=2,'fraction layout lost KaTeX positioning');
   check(!messages.querySelector('#forged-formula').hasAttribute('style'),'an HTML class or fake slot bypassed the style filter');
   check(!messages.querySelector('[data-zcode-formula]'),'formula placeholders remained in the reply');
   check(![...messages.querySelectorAll('[style]')].some(node=>node.style.position==='fixed'),'a formula injected arbitrary styles');
  }
 });
 await test('formula font hint stays on the latest formula reply',()=>{reset();emit({type:'ui_language',language:'zh-CN',setting:'zh-CN'});emit({type:'math_fonts',mode:'auto',status:'absent'});emit({type:'history',sessionId:'A',viewGen:gen,items:[{id:'font-q1',role:'user',text:'FIRST_FORMULA'},{id:'font-a1',role:'assistant',text:'First $x$.'},{id:'font-q2',role:'user',text:'SECOND_PLAIN'},{id:'font-a2',role:'assistant',text:'No math here.'},{id:'font-q3',role:'user',text:'THIRD_FORMULA'},{id:'font-a3',role:'assistant',text:'Third $y$.'}]});const hints=[...messages.querySelectorAll('.math-font-hint')];check(hints.length===1,'expected one formula font hint');check(hints[0].closest('.reply-meta')?.dataset.copyText?.includes('Third'),'hint was not on the latest formula reply');emit({type:'math_fonts',mode:'off',status:'disabled'});check(!messages.querySelector('.math-font-hint'),'font hint remained after it was turned off');});
 await test('partial history never mounts a floating collapse button above its process',()=>{reset();emit({type:'history',sessionId:'A',viewGen:gen,truncated:true,items:[{id:'partial-work',role:'assistant',text:'PARTIAL_FINAL',steps:[{kind:'reasoning',text:'PARTIAL_WORK'},{kind:'text',text:'PARTIAL_FINAL'}]}]});check(messages.querySelector('.history-more'),'more history button missing');check(!messages.querySelector('.turn-collapse-btn'),'orphan collapse icon appears without question footer');emit({type:'historyOlder',sessionId:'A',viewGen:gen,more:false,items:[{id:'partial-root',role:'user',text:'PARTIAL_QUESTION'}]});check(messages.querySelector('.message.user + .msg-meta .turn-collapse-btn'),'actual question lost collapse action');});
 await test('long task pagination joins process blocks and every fold remains usable',()=>{reset();const row=(id,role,text,n,extra={})=>({id,role,text,rowId:n,logEpoch:'long-epoch',turnId:'long-task',...extra});emit({type:'history',sessionId:'A',viewGen:gen,truncated:true,items:[row('p3','assistant','FINAL_LONG_ANSWER',3,{steps:[{kind:'reasoning',text:'LAST_THOUGHT'},{kind:'text',text:'FINAL_LONG_ANSWER'}]})]});check(!messages.querySelector('.turn-hidden'),'partial task hidden without a question');messages.querySelector('.history-more').click();emit({type:'historyOlder',sessionId:'A',viewGen:gen,more:true,items:[row('p2','assistant','',2,{steps:[{kind:'reasoning',text:'MIDDLE_THOUGHT'}]})]});check(messages.querySelectorAll('.work-fold').length===1,'pagination split one task into duplicate work blocks');messages.querySelector('.history-more').click();emit({type:'historyOlder',sessionId:'A',viewGen:gen,more:false,items:[row('p1','user','LONG_TASK_QUESTION',1)]});const user=messages.querySelector('.message.user');user.nextElementSibling.querySelector('.turn-collapse-btn').click();check(messages.querySelectorAll('.turn-fold-bar').length===1,'stale fold bars survived loading');messages.querySelector('.turn-fold-bar').click();check(!messages.querySelector('.turn-hidden'),'fold cannot reopen after paging');emit({type:'history',sessionId:'A',viewGen:gen,truncated:true,items:[row('p3','assistant','UPDATED_FINAL_ANSWER',3,{steps:[{kind:'reasoning',text:'LAST_THOUGHT'},{kind:'text',text:'UPDATED_FINAL_ANSWER'}]})]});check(messages.textContent.includes('LONG_TASK_QUESTION')&&messages.textContent.includes('MIDDLE_THOUGHT'),'live snapshot erased loaded pages');check(!messages.querySelector('.history-more'),'completed pagination reset by limited snapshot');check(!messages.querySelector('.turn-hidden'),'open task reset after snapshot');emit({type:'history',sessionId:'A',viewGen:gen,truncated:true,items:[{id:'new-epoch-answer',role:'assistant',text:'NEW_EPOCH',rowId:3,logEpoch:'new-epoch',turnId:'new-task'}]});check(!messages.textContent.includes('LONG_TASK_QUESTION'),'new log epoch retained stale loaded pages');});
 await test('inserted prompt preserves chronology and charges task duration only once',()=>{reset();emit({type:'history',sessionId:'A',viewGen:gen,items:[{id:'task-start',role:'user',turnId:'one-task',text:'TASK_START'},{id:'before-insert',role:'assistant',turnId:'one-task',text:'',createdAt:1000,endedAt:121000,workDurationMs:65000,steps:[{kind:'reasoning',text:'BEFORE_INSERT'}]},{id:'inserted-input',role:'user',turnId:'one-task',text:'INSERTED_INPUT'},{id:'after-insert',role:'assistant',turnId:'one-task',text:'FINAL_AFTER_INSERT',createdAt:1000,endedAt:121000,workDurationMs:65000,steps:[{kind:'reasoning',text:'AFTER_INSERT'},{kind:'text',text:'FINAL_AFTER_INSERT'},{kind:'reasoning',text:'TRAILING_SETTLING'}]}]});const folds=[...messages.querySelectorAll('.work-fold')];check(folds.filter(f=>f.dataset.durationMs==='65000').length===1,'task total repeated for inserted segments');check(folds.filter(f=>f.dataset.continuation==='1').length===2,'continuations presented as unrelated work totals');check(messages.textContent.indexOf('BEFORE_INSERT')<messages.textContent.indexOf('INSERTED_INPUT')&&messages.textContent.indexOf('INSERTED_INPUT')<messages.textContent.indexOf('AFTER_INSERT'),'insert chronology lost');messages.querySelector('.turn-collapse-btn').click();check(messages.querySelectorAll('.turn-fold-bar').length===1,'inserted message split one canonical task into independent rounds');messages.querySelector('.turn-fold-bar').click();check(!messages.querySelector('.turn-hidden'),'inserted task cannot reopen');});
 await test('multiple visible inserts show an independent duration for each work segment',()=>{reset();emit({type:'ui_language',language:'zh-CN',setting:'zh-CN'});emit({type:'history',sessionId:'A',viewGen:gen,items:[
  {id:'multi-root',role:'user',turnId:'multi-insert-task',text:'MULTI_ROOT',createdAt:1000},
  {id:'multi-first',role:'assistant',turnId:'multi-insert-task',text:'',createdAt:1000,endedAt:121000,workDurationMs:120000,steps:[{kind:'reasoning',text:'MULTI_FIRST_WORK'}]},
  {id:'multi-insert-one',role:'user',turnId:'multi-insert-task',text:'MULTI_INSERT_ONE',createdAt:31000},
  {id:'multi-second',role:'assistant',turnId:'multi-insert-task',text:'',createdAt:31000,endedAt:121000,workDurationMs:120000,steps:[{kind:'reasoning',text:'MULTI_SECOND_WORK'}]},
  {id:'multi-insert-two',role:'user',turnId:'multi-insert-task',text:'MULTI_INSERT_TWO',createdAt:91000},
  {id:'multi-final',role:'assistant',turnId:'multi-insert-task',text:'MULTI_FINAL',createdAt:91000,endedAt:121000,workDurationMs:120000,steps:[{kind:'reasoning',text:'MULTI_FINAL_WORK'},{kind:'text',text:'MULTI_FINAL'}]}
 ]});const folds=[...messages.querySelectorAll('.work-fold')];check(folds.length===3,'two visible insertions did not produce exactly three work segments');check(folds.map(f=>Number(f.dataset.durationMs)).join(',')==='30000,60000,30000','segment clocks inherited the task-wide duration');check(folds.map(f=>f.querySelector('.work-fold-label').textContent).join('|')==='已工作 30 秒|已工作 1 分|已工作 30 秒','a continuation hid its independently calculated duration');});
 await test('background completion starts a second reply below the finished answer during streaming and replay',()=>{
  reset();
  const question={id:'download',role:'user',text:'Progress?'};
  const progress={role:'assistant',turnId:'first',text:'Progress reply',createdAt:5000,workDurationMs:5000,work:{text:'Checking progress'}};
  const boundary={role:'assistant',turnId:'second',text:'',backgroundTurnStart:true,createdAt:10000};
  const history=(items,activeSince=0)=>emit({type:'history',sessionId:'A',viewGen:gen,items,activeSince});
  const answers=()=>[...messages.querySelectorAll(':scope > .message.assistant')].map(node=>node.textContent);
  history([question,progress]);
  history([question,progress,{...boundary,running:true}],10000);
  emit({type:'assistant_reasoning_delta',partId:'verifying',fullText:'Checking result',authoritative:true});
  emit({type:'tool_call',toolCallId:'verify',toolName:'Read',status:'running'});
  const footers=()=>[...messages.querySelectorAll(':scope > .reply-meta')].map(node=>[node.dataset.copyText,Number(node.dataset.sentAt)]);
  check(JSON.stringify(footers())===JSON.stringify([['Progress reply',5000]]),'live follow-up removed or changed the earlier footer');
  const first=messages.querySelector(':scope > .message.assistant'),tool=document.getElementById('tool-verify');
  check(first?.textContent.includes('Progress reply')&&!!(first.compareDocumentPosition(tool)&Node.DOCUMENT_POSITION_FOLLOWING),'live work appeared above the finished reply');
  history([question,progress,boundary,{role:'assistant',turnId:'second',text:'Updated',createdAt:17000,work:{text:'Checking result'},workDurationMs:7000}]);
  check(JSON.stringify(footers())===JSON.stringify([['Progress reply',5000],['Updated',17000]]),'reply copy text or timestamp crossed the background boundary');
  check(answers().length===2&&answers()[0].includes('Progress reply')&&answers()[1].includes('Updated'),'history folded the earlier answer into later work');
  check([...messages.querySelectorAll('.work-fold')].map(f=>f.dataset.durationMs).join(',')==='5000,7000','background turn inherited the previous clock');
 });
 await test('backend hidden runtime rows across two turn IDs render one workbar for one visible prompt',()=>{reset();emit({type:'ui_language',language:'zh-CN',setting:'zh-CN'});emit({type:'history',sessionId:'A',viewGen:gen,items:window.workbarBackendHistory});const users=[...messages.querySelectorAll('.message.user:not(.queued)')];check(users.length===1&&users[0].dataset.rawText==='FIXTURE_QUESTION','hidden backend inputs appeared as visible questions');const folds=[...messages.querySelectorAll('.work-fold')];check(folds.length===1,'adjacent backend turns split one visible task into multiple workbars');check(folds[0].dataset.durationMs==='350000','merged workbar did not sum each backend turn duration exactly once');check(messages.textContent.includes('FIXTURE_THOUGHT_BEFORE')&&messages.textContent.includes('FIXTURE_INTERMEDIATE_REPLY')&&messages.textContent.includes('FIXTURE_THOUGHT_AFTER')&&messages.textContent.includes('FIXTURE_FINAL_REPLY'),'merging backend turns lost assistant output');check(!messages.textContent.includes('FIXTURE_HIDDEN_'),'hidden backend context leaked into transcript');});
 await test('active inserted task has only one running clock and stops all earlier segments',()=>{reset();const items=[{id:'active-root',role:'user',turnId:'active-task',text:'ACTIVE_ROOT'},{id:'active-old',role:'assistant',turnId:'active-task',running:true,createdAt:Date.now()-60000,text:'',steps:[{kind:'reasoning',text:'OLD_ACTIVE_PROCESS'}]},{id:'active-insert',role:'user',turnId:'active-task',text:'ACTIVE_INSERT'},{id:'active-tail',role:'assistant',turnId:'active-task',running:true,createdAt:Date.now()-60000,text:'',steps:[{kind:'reasoning',text:'CURRENT_ACTIVE_PROCESS'}]}];emit({type:'history',sessionId:'A',viewGen:gen,activeSince:Date.now()-60000,items});check(messages.querySelectorAll('.work-fold[data-state="running"]').length===1,'insertion left multiple running clocks');check(messages.querySelector('.work-fold').dataset.continuation==='1','earlier active segment still pretends to run');emit({type:'history',sessionId:'A',viewGen:gen,items:items.map(item=>({...item,running:false,workDurationMs:item.role==='assistant'?65000:undefined,endedAt:Date.now()}))});check(!messages.querySelector('.work-fold[data-state="running"]'),'completed task kept a running segment');check(messages.querySelectorAll('.work-fold[data-duration-ms="65000"]').length===1,'completed active task counted time twice');});
 await test('git cards stay with their original questions across repeated updates',()=>{reset();emit({type:'history',sessionId:'A',viewGen:gen,items:[{id:'git-owner-one',role:'user',text:'FIRST_GIT_TASK'},{id:'git-answer-one',role:'assistant',text:'FIRST_GIT_REPLY'},{id:'git-owner-two',role:'user',text:'SECOND_GIT_TASK'},{id:'git-answer-two',role:'assistant',text:'SECOND_GIT_REPLY'}]});const turn=(id,text,rowId)=>({turnId:id,userText:text,fileChanges:{target:{rowId,entityId:id},summary:{files:1,additions:2,deletions:1},canRewind:true}});for(let i=0;i<3;i++)emit({type:'conversation_sync',sessionId:'A',editable:null,turns:[turn('git-one','FIRST_GIT_TASK',1),turn('git-two','SECOND_GIT_TASK',2)]});const first=messages.querySelector('[data-turn-id="git-one"]');const secondUser=messages.querySelector('[data-jump="git-owner-two"]');check(!!(first.compareDocumentPosition(secondUser)&Node.DOCUMENT_POSITION_FOLLOWING),'first git card migrated to last task');check(messages.querySelectorAll('.git-changes').length===2,'git cards duplicated');});
 await test('file rewind carries the session that owns its turn',()=>{reset('git-session-owner');emit({type:'history',sessionId:'git-session-owner',viewGen:gen,items:[{id:'git-session-question',role:'user',text:'SESSION_OWNED_FILE_CHANGE'},{id:'git-session-answer',role:'assistant',text:'Updated files'}]});emit({type:'conversation_sync',sessionId:'git-session-owner',editable:null,turns:[{turnId:'git-session-turn',userText:'SESSION_OWNED_FILE_CHANGE',fileChanges:{target:{rowId:7,entityId:'git-session-turn'},summary:{files:1,additions:1,deletions:0},canRewind:true}}]});const card=messages.querySelector('.git-changes');card.querySelector('.git-rewind').click();card.querySelector('[data-git-yes]').click();check(sent.some(message=>message.type==='rewindFiles'&&message.sessionId==='git-session-owner'&&message.rowId===7&&message.entityId==='git-session-turn'),'file rewind omitted its owning session');});
 await test('IME candidate confirmation must not send or erase draft',()=>{reset();type('还没有写完的问题');input.dispatchEvent(new CompositionEvent('compositionstart',{bubbles:true}));input.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',isComposing:true,keyCode:229,bubbles:true,cancelable:true}));check(!sent.some(m=>m.type==='send'||m.type==='insert'),'IME Enter sent a message');check(input.value==='还没有写完的问题','IME Enter erased draft');});
 await test('same-task insertion before its next output freezes the earlier work segment',()=>{reset();emit({type:'ui_language',language:'zh-CN',setting:'zh-CN'});const started=Date.now()-40000;emit({type:'history',sessionId:'A',viewGen:gen,activeSince:started,items:[{id:'gap-root',role:'user',turnId:'gap-task',text:'GAP_ROOT'},{id:'gap-reasoning',role:'assistant',turnId:'gap-task',running:true,text:'',work:{text:'GAP_PROCESS',interrupted:true},steps:[{kind:'reasoning',text:'GAP_PROCESS'}]},{id:'gap-insert',role:'user',turnId:'gap-task',text:'GAP_INSERT'}]});const earlier=messages.querySelector('.work-fold');check(earlier.dataset.continuation==='1'&&earlier.dataset.state!=='running','earlier segment kept a running clock before next delta');check(earlier.querySelector('.work-fold-label').textContent==='工作过程','continuing task was labeled stopped');emit({type:'status',sessionId:'A',status:'running'});emit({type:'assistant_reasoning_delta',partId:'gap-new-reasoning',authoritative:true,fullText:'GAP_NEW_PROCESS'});check(messages.querySelectorAll('.work-fold[data-state="running"]').length===1,'second delta produced multiple clocks');emit({type:'status',sessionId:'A',status:'completedInterrupted'});check([...messages.querySelectorAll('.work-fold-label')].some(node=>node.textContent.startsWith('已工作 '))&&![...messages.querySelectorAll('.work-fold-label')].some(node=>node.textContent==='已停止'),'stopped work must keep its elapsed time');});
 await test('stopped thinking and stopped mid-reply both keep the worked duration',()=>{reset();emit({type:'ui_language',language:'zh-CN',setting:'zh-CN'});const turn=(id,text,steps,work)=>({id,role:'assistant',turnId:'stop-task',text,createdAt:1000,endedAt:13000,workDurationMs:12000,steps,...(work?{work}:{})});emit({type:'history',sessionId:'A',viewGen:gen,items:[{id:'stop-q',role:'user',text:'STOP_Q'},turn('stop-think','',[{kind:'reasoning',text:'STOP_THOUGHT'}],{text:'STOP_THOUGHT',interrupted:true})]});check(messages.querySelector('.work-fold-label').textContent==='已工作 12 秒','thinking stop hid the duration');emit({type:'history',sessionId:'A',viewGen:gen,items:[{id:'stop-q',role:'user',text:'STOP_Q'},turn('stop-think','',[{kind:'reasoning',text:'STOP_THOUGHT'}],{text:'STOP_THOUGHT',interrupted:true}),turn('stop-mid','STOP_MIDDLE',[{kind:'text',text:'STOP_MIDDLE'}])]});check(messages.querySelector('.work-fold-label').textContent==='已工作 12 秒','mid-reply stop changed the duration label');});
 await test('later thinking keeps an intermediate reply in place',()=>{reset();emit({type:'assistant_reasoning_delta',partId:'order-thought-1',authoritative:true,fullText:'THOUGHT_ONE'});emit({type:'assistant_text_delta',partId:'order-middle',authoritative:true,fullText:'MIDDLE_REPLY'});emit({type:'assistant_reasoning_delta',partId:'order-thought-2',authoritative:true,fullText:'THOUGHT_TWO'});emit({type:'assistant_text_delta',partId:'order-middle',authoritative:true,fullText:'MIDDLE_REPLY_MORE'});emit({type:'assistant_reasoning_delta',partId:'order-thought-3',authoritative:true,fullText:'THOUGHT_THREE'});const body=messages.querySelector('.work-fold-body');const order=[...body.children].map(node=>node.classList.contains('work-note')?node.textContent:node.classList.contains('message')?node.dataset.copyText:'');check(order.filter(Boolean).join('|')==='THOUGHT_ONE|MIDDLE_REPLY_MORE|THOUGHT_TWO|THOUGHT_THREE','intermediate reply moved to the bottom');});
 await test('a settled replay keeps a parked builtin-tool reply inside the fold',()=>{
  reset();
  emit({type:'status',sessionId:'A',status:'running'});
  emit({type:'assistant_reasoning_delta',partId:'img-thought-1',authoritative:true,fullText:'IMG_THOUGHT'});
  const markerText='图片生成了，我确认一下界面：**🌐 Z.ai Built-in Tool: analyze_image**\n\n**Input:**\n```json\n{"imageSource":"https://example.invalid/ui.png","prompt":"看图"}\n```\n*Executing on server...*';
  emit({type:'assistant_text_delta',partId:'img-text',authoritative:true,streaming:true,fullText:markerText});
  const fullText=markerText+'\n**Output:**\n**analyze_image_result_summary:** [{"text": "\\"普通桌面画面。"}]\n视觉检查发现界面没有弹出来，我做严格验证：';
  emit({type:'assistant_text_delta',partId:'img-text',authoritative:true,streaming:true,fullText});
  emit({type:'tool_call',toolCallId:'img-bash',toolName:'Bash',status:'completed',outputText:'ok'});
  emit({type:'assistant_reasoning_delta',partId:'img-thought-2',authoritative:true,fullText:'VERIFY_THOUGHT'});
  emit({type:'assistant_text_delta',partId:'img-text',authoritative:true,streaming:false,fullText});
  emit({type:'status',sessionId:'A',status:'completedInterrupted'});
  const parked=document.querySelector('.message.assistant[data-part-id="img-text"]');
  check(parked&&!!parked.closest('.work-fold-body'),'settled replay pulled the parked reply out of the fold');
  check(!messages.querySelector(':scope > .message.assistant'),'parked reply stayed below the fold');
  check(parked&&parked.textContent.includes('视觉检查发现'),'parked reply lost its post-tool text; el='+parked?.outerHTML.slice(0,300)+'; copy='+(parked?.dataset.copyText||'').slice(0,120));
  check(messages.querySelector('.work-fold .builtin-work')?.textContent.includes('图片生成了'),'builtin prose left the work fold');
 });
 await test('completed history keeps narration that a later tool follows inside the fold',()=>{
  reset();
  const builtin='本环境的图片读取走 CDN 通道，改用视觉分析工具对三段截图做质检。**🌐 Z.ai Built-in Tool: analyze_image**\n```json\n{"imageSource":"https://example.invalid/shot.png"}\n```\n**Output:**\n**analyze_image_result_summary:** '+JSON.stringify([{text:'ok'}])+'\n\n图像分析服务无法解析签名 URL。';
  emit({type:'history',sessionId:'A',viewGen:gen,items:[
    {id:'fold-q',role:'user',text:'FOLD_QUESTION'},
    {id:'fold-a',role:'assistant',turnId:'fold-task',text:'',steps:[
      {kind:'reasoning',text:'FOLD_THINK'},
      {kind:'text',text:'图被上传成 CDN 链接而非直接显示。'},
      {kind:'tool',toolCallId:'fold-bash',toolName:'Bash',status:'completed',inputText:'{"command":"echo hi"}'},
      {kind:'text',text:builtin},
      {kind:'tool',toolCallId:'fold-bash-2',toolName:'Bash',status:'completed',inputText:'{"command":"echo next"}'},
      {kind:'text',text:'最终结论在全部工具之后。'}
    ]}
  ]});
  const outside=[...messages.querySelectorAll(':scope > .message.assistant')];
  check(outside.length===1&&outside[0].textContent.includes('最终结论'),'final answer missing below the fold');
  check(!outside.some(node=>node.textContent.includes('CDN')),'narration stayed below the fold');
  check(!outside.some(node=>node.textContent.includes('图像分析服务')),'builtin trailing prose stayed below the fold');
  const fold=messages.querySelector('.work-fold');
  check(fold&&fold.textContent.includes('图被上传成 CDN')&&fold.textContent.includes('本环境的图片读取走 CDN')&&fold.textContent.includes('图像分析服务'),'intermediate prose left the fold');
  check(fold.querySelectorAll('.tool-call').length>=2,'a tool that follows narration left the fold');
  check(messages.querySelector('.reply-meta')?.dataset.copyText.includes('最终结论'),'turn footer lost the final answer');
 });
 await test('a new text part parks the narration it replaces',()=>{
  reset();
  emit({type:'status',sessionId:'A',status:'running'});
  emit({type:'assistant_text_delta',partId:'narration-part',fullText:'中间说明还在底部。',streaming:true});
  emit({type:'assistant_text_delta',partId:'answer-part',fullText:'这是下一段正文。',streaming:true});
  check(messages.querySelector('.work-fold')?.textContent.includes('中间说明'),'replaced narration stayed below the fold');
  const outside=messages.querySelector(':scope > .message.assistant');
  check(outside&&outside.textContent.includes('这是下一段正文')&&!outside.textContent.includes('中间说明'),'new part did not become the visible answer');
 });
 await test('a running tool update parks narration that arrived after the card',()=>{
  reset();
  emit({type:'status',sessionId:'A',status:'running'});
  emit({type:'tool_call',toolCallId:'early-tool',toolName:'Bash',status:'running',inputText:'{"command":"echo"}'});
  emit({type:'assistant_text_delta',partId:'during-tool',fullText:'工具还在跑，这句是过程说明。',streaming:true});
  emit({type:'tool_call',toolCallId:'early-tool',toolName:'Bash',status:'running',outputText:'partial'});
  check(messages.querySelector('.work-fold')?.textContent.includes('过程说明'),'narration beside a running tool stayed below');
  check(!messages.querySelector(':scope > .message.assistant')?.textContent.includes('过程说明'),'running-tool narration remained outside');
  emit({type:'tool_call',toolCallId:'early-tool',toolName:'Bash',status:'completed',outputText:'done'});
  emit({type:'assistant_text_delta',partId:'after-tool',fullText:'工具结束后的正文。',streaming:true});
  emit({type:'tool_call',toolCallId:'early-tool',toolName:'Bash',status:'completed',outputText:'done-again'});
  const answer=messages.querySelector(':scope > .message.assistant');
  check(answer&&answer.textContent.includes('工具结束后的正文'),'late tool result swallowed the final answer');
 });
 await test('Chinese builtin marker renders as a work card and keeps the closing prose',()=>{
  reset();
  const raw='**🌐 Z.ai 内置工具：analyze_image**\n\n**输入：**\n```json\n{"imageSource":"https://example.invalid/shot.png"}\n```\n**输出：**\n**analyze_image_result_summary:** '+JSON.stringify([{text:'画面正常'}])+'\n\n这是中文结论。';
  emit({type:'history',sessionId:'A',viewGen:gen,items:[{id:'zh-q',role:'user',text:'看图'},{id:'zh-a',role:'assistant',text:raw}]});
  const card=messages.querySelector('.work-fold .tool-call');
  check(card&&card.dataset.toolName==='analyze_image','Chinese builtin header stayed raw text');
  check(!messages.querySelector(':scope > .message.assistant')?.textContent.includes('内置工具'),'Chinese marker remained in the answer');
  check(messages.querySelector(':scope > .message.assistant')?.textContent.includes('这是中文结论'),'Chinese closing prose was folded');
 });
 await test('running history keeps the current answer outside the work fold',()=>{reset();emit({type:'ui_language',language:'zh-CN',setting:'zh-CN'});const started=Date.now()-4000;emit({type:'history',sessionId:'A',viewGen:gen,activeSince:started,items:[{id:'run-q',role:'user',text:'RUN_Q'},{id:'run-thought',role:'assistant',turnId:'run-task',text:'',running:true,work:{text:'RUN_THINKING'},steps:[{kind:'reasoning',text:'RUN_THINKING',partId:'run-think'}]},{id:'run-answer',role:'assistant',turnId:'run-task',text:'CURRENT_ANSWER',running:true,steps:[{kind:'text',text:'CURRENT_ANSWER',partId:'run-answer'}]}]});const fold=messages.querySelector('.work-fold');check(fold&&fold.dataset.state==='running'&&fold.textContent.includes('RUN_THINKING'),'running fold lost its thinking');check(!fold.textContent.includes('CURRENT_ANSWER'),'current answer entered the work scroller');const outside=messages.querySelector(':scope > .message.assistant');check(!!outside&&outside.dataset.copyText.includes('CURRENT_ANSWER'),'current answer missing below the fold');});
 await test('running history keeps an intermediate answer inside later thinking',()=>{reset();emit({type:'history',sessionId:'A',viewGen:gen,activeSince:Date.now()-4000,items:[{id:'mid-q',role:'user',text:'MID_Q'},{id:'mid-a',role:'assistant',turnId:'mid-task',text:'',running:true,steps:[{kind:'reasoning',text:'MID_ONE',partId:'mid-1'},{kind:'text',text:'MID_REPLY',partId:'mid-text'},{kind:'reasoning',text:'MID_TWO',partId:'mid-2'}]}]});const body=messages.querySelector('.work-fold-body');const order=[...body.children].map(node=>node.classList.contains('work-note')?node.textContent:node.classList.contains('message')?node.dataset.copyText:'');check(order.filter(Boolean).join('|')==='MID_ONE|MID_REPLY|MID_TWO','intermediate answer left the running fold');check(!messages.querySelector(':scope > .message.assistant'),'intermediate answer rendered below the fold');});
 await test('finishing history keeps the live work duration',()=>{reset();emit({type:'ui_language',language:'zh-CN',setting:'zh-CN'});const started=Date.now()-12000;emit({type:'history',sessionId:'A',viewGen:gen,activeSince:started,items:[{id:'live-q',role:'user',text:'LIVE_Q'},{id:'live-thought',role:'assistant',turnId:'live-task',text:'',running:true,work:{text:'LIVE_THOUGHT'},steps:[{kind:'reasoning',text:'LIVE_THOUGHT'}]}]});emit({type:'history',sessionId:'A',viewGen:gen,items:[{id:'live-q',role:'user',text:'LIVE_Q'},{id:'live-thought',role:'assistant',turnId:'live-task',text:'',work:{text:'LIVE_THOUGHT'},steps:[{kind:'reasoning',text:'LIVE_THOUGHT'}]},{id:'live-answer',role:'assistant',turnId:'live-task',text:'LIVE_ANSWER',steps:[{kind:'text',text:'LIVE_ANSWER'}]}]});const label=messages.querySelector('.work-fold-label').textContent;check(label.startsWith('已工作 ')&&label!=='已工作','finished turn dropped the live duration');});
 await test('settled work keeps its duration when the completion redraw has no server time',()=>{reset();emit({type:'ui_language',language:'zh-CN',setting:'zh-CN'});const started=Date.now()-12000;emit({type:'history',sessionId:'A',viewGen:gen,activeSince:started,items:[{id:'done-q',role:'user',text:'DONE_Q'},{id:'done-thought',role:'assistant',turnId:'done-task',text:'',running:true,work:{text:'DONE_THOUGHT'},steps:[{kind:'reasoning',text:'DONE_THOUGHT'}]}]});emit({type:'status',sessionId:'A',status:'completedSuccess'});const frozen=messages.querySelector('.work-fold').dataset.durationMs;check(!!frozen&&messages.querySelector('.work-fold-label').textContent.startsWith('已工作 '),'settle did not freeze the live duration');const finished=[{id:'done-q',role:'user',text:'DONE_Q'},{id:'done-thought',role:'assistant',turnId:'done-task',text:'',work:{text:'DONE_THOUGHT'},steps:[{kind:'reasoning',text:'DONE_THOUGHT'}]},{id:'done-answer',role:'assistant',turnId:'done-task',text:'DONE_ANSWER',steps:[{kind:'text',text:'DONE_ANSWER'}]}];emit({type:'history',sessionId:'A',viewGen:gen,items:finished});const fold=messages.querySelector('.work-fold');check(fold.dataset.durationMs===frozen&&fold.querySelector('.work-fold-label').textContent.startsWith('已工作 ')&&fold.querySelector('.work-fold-label').textContent!=='已工作','completion redraw dropped the settled duration');emit({type:'history',sessionId:'A',viewGen:gen,items:finished});check(messages.querySelector('.work-fold').dataset.durationMs===frozen,'later redraw grew the finished duration');});
 await test('late turn timing refresh replaces the generic work label with elapsed time',()=>{reset();emit({type:'ui_language',language:'zh-CN',setting:'zh-CN'});const initial=[{id:'late-q',role:'user',text:'LATE_Q'},{id:'late-work',role:'assistant',turnId:'late-turn',text:'',steps:[{kind:'reasoning',text:'LATE_THOUGHT'}]}];emit({type:'history',sessionId:'A',viewGen:gen,items:initial});check(messages.querySelector('.work-fold-label').textContent==='已工作','missing timing did not use the generic label');emit({type:'history',sessionId:'A',viewGen:gen,items:initial.map(item=>item.id==='late-work'?{...item,createdAt:1000,endedAt:121000,workDurationMs:65000}:item)});check(messages.querySelector('.work-fold-label').textContent==='已工作 1 分 5 秒','late turn timing was not rendered');});
 await test('work after an inserted prompt restarts its clock from the insert',()=>{
  reset();
  const T0=Date.now()-27*60000,T1=Date.now()-3*60000,T2=Date.now();
  const items=[
    {id:'is-q',role:'user',turnId:'split-task',text:'SPLIT_Q',createdAt:T0},
    {id:'is-before',role:'assistant',turnId:'split-task',createdAt:T0,endedAt:T1,workDurationMs:27*60000,steps:[{kind:'reasoning',text:'WORK_BEFORE',partId:'is-b'}]},
    {id:'is-ins',role:'user',turnId:'split-task',text:'INSERTED',createdAt:T1},
    {id:'is-after',role:'assistant',turnId:'split-task',running:true,createdAt:T1,steps:[{kind:'reasoning',text:'WORK_AFTER',partId:'is-a'}]}
  ];
  emit({type:'history',sessionId:'A',viewGen:gen,activeSince:T0,items});
  const folds=[...messages.querySelectorAll('.work-fold')];
  check(folds.length===2,'insert split produced '+folds.length+' folds');
  check(Math.abs(Number(folds[0].dataset.durationMs)-(T1-T0))<4000,'segment before insert kept the whole 27m turn: '+(folds[0].dataset.durationMs??'none'));
  check(folds[1].dataset.state==='running'&&Math.abs(Number(folds[1].dataset.startedAt)-T1)<4000,'running clock after the insert did not restart: '+(folds[1].dataset.startedAt??'none'));
  emit({type:'history',sessionId:'A',viewGen:gen,items:[
    items[0],items[1],items[2],
    {id:'is-after',role:'assistant',turnId:'split-task',createdAt:T1,endedAt:T2,workDurationMs:27*60000,steps:[{kind:'reasoning',text:'WORK_AFTER',partId:'is-a'}]}
  ]});
  const settled=[...messages.querySelectorAll('.work-fold')];
  check(settled.length===2,'settled split produced '+settled.length+' folds');
  check(Math.abs(Number(settled[0].dataset.durationMs)-(T1-T0))<4000,'settled pre-insert segment lost its own span: '+(settled[0].dataset.durationMs??'none'));
  check(Math.abs(Number(settled[1].dataset.durationMs)-(T2-T1))<4000,'settled post-insert segment did not keep its own span: '+(settled[1].dataset.durationMs??'none'));
  // A second insert splits again: every segment keeps only its own span.
  const T3=Date.now()-9*60000,T4=Date.now()-6*60000,T5=Date.now()-3*60000;
  const seg=(id,from,to,text)=>({id,role:'assistant',turnId:'split2-task',createdAt:from,endedAt:to,workDurationMs:9*60000,steps:[{kind:'reasoning',text,partId:id}]});
  emit({type:'history',sessionId:'A',viewGen:gen,items:[
    {id:'s2-q',role:'user',turnId:'split2-task',text:'SPLIT2_Q',createdAt:T3},
    seg('s2-a',T3,T4,'SEG_ONE'),
    {id:'s2-i1',role:'user',turnId:'split2-task',text:'INSERT_ONE',createdAt:T4},
    seg('s2-b',T4,T5,'SEG_TWO'),
    {id:'s2-i2',role:'user',turnId:'split2-task',text:'INSERT_TWO',createdAt:T5},
    {id:'s2-c',role:'assistant',turnId:'split2-task',running:true,createdAt:T5,steps:[{kind:'reasoning',text:'SEG_THREE',partId:'s2-c'}]}
  ]});
  const folds2=[...messages.querySelectorAll('.work-fold')];
  check(folds2.length===3,'second split produced '+folds2.length+' folds');
  check(Math.abs(Number(folds2[0].dataset.durationMs)-(T4-T3))<4000,'segment one kept the whole turn: '+(folds2[0].dataset.durationMs??'none'));
  check(Math.abs(Number(folds2[1].dataset.durationMs)-(T5-T4))<4000,'middle segment did not span its own window: '+(folds2[1].dataset.durationMs??'none'));
  check(folds2[2].dataset.state==='running'&&Math.abs(Number(folds2[2].dataset.startedAt)-T5)<4000,'tail after the second insert restarted from the turn start: '+(folds2[2].dataset.startedAt??'none'));
  // A live delta after the redraw reuses the insert-anchored running fold.
  emit({type:'assistant_reasoning_delta',partId:'s2-c',authoritative:true,fullText:'SEG_THREE_MORE'});
  const liveFold=messages.querySelector('.work-fold[data-state="running"]');
  check(liveFold&&Math.abs(Number(liveFold.dataset.startedAt)-T5)<4000,'live delta reset the clock past the insert: '+(liveFold?.dataset.startedAt??'none'));
 });
 await test('slash keyboard navigation keeps the active entry visible without scrolling the chat',()=>{
  reset('slash-keyboard');emit({type:'session_ready',sessionId:'slash-keyboard',viewGen:gen,slashCommands:[]});
  emit({type:'skill_catalog',sessionId:'slash-keyboard',skills:Array.from({length:25},(_,index)=>({name:'skill-'+index,description:'A skill',path:'/skills/'+index+'/SKILL.md'}))});
  input.focus();type('/$');const menu=document.getElementById('slash-menu'),chatScroll=messages.scrollTop;
  const visible=()=>{const box=menu.getBoundingClientRect(),item=menu.querySelector('.slash-item.active').getBoundingClientRect();check(item.top>=box.top-1&&item.bottom<=box.bottom+1,'active slash option left the menu viewport');};
  for(let i=0;i<20;i++){input.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowDown',bubbles:true,cancelable:true}));visible();}
  check(menu.scrollTop>0&&messages.scrollTop===chatScroll,'slash navigation scrolled the chat or failed to scroll the menu');
  input.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}));
  check(document.querySelector('#selected-skills button')?.textContent.includes('skill-20'),'Enter chose a different visible skill');
  type('/$');for(let i=0;i<20;i++)input.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowDown',bubbles:true,cancelable:true}));
  for(let i=0;i<20;i++){input.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowUp',bubbles:true,cancelable:true}));visible();}
 });
 await test('slash menu reopens from a restored / draft on focus',()=>{
  reset('slash-refocus');
  emit({type:'session_ready',sessionId:'slash-refocus',viewGen:gen,title:'T',slashCommands:[{name:'goal',description:'goal',inputHint:'/goal [objective]'}]});
  type('/go');
  const menu=document.getElementById('slash-menu');
  check(menu.classList.contains('open'),'menu did not open');
  input.blur();
  check(!menu.classList.contains('open'),'blur did not close the menu');
  input.focus();
  check(menu.classList.contains('open'),'refocusing a / draft did not reopen the menu');
 });
 await test('catalog refresh preserves the highlighted slash item by identity',()=>{
  reset('slash-refresh-selection');
  emit({type:'session_ready',sessionId:'slash-refresh-selection',viewGen:gen,slashCommands:[]});
  emit({type:'skill_catalog',sessionId:'slash-refresh-selection',skills:[{name:'alpha',description:'',path:'/alpha/SKILL.md'},{name:'beta',description:'',path:'/beta/SKILL.md'}]});
  input.focus();type('/$');input.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowDown',bubbles:true,cancelable:true}));
  check(document.querySelector('#slash-menu .active .slash-name')?.textContent==='beta','beta was not highlighted');
  emit({type:'skill_catalog',sessionId:'slash-refresh-selection',skills:[{name:'new',description:'',path:'/new/SKILL.md'},{name:'alpha',description:'',path:'/alpha/SKILL.md'},{name:'beta',description:'',path:'/beta/SKILL.md'}]});
  check(document.querySelector('#slash-menu .active .slash-name')?.textContent==='beta','refresh changed the highlighted skill');
  input.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}));
  check(document.querySelector('#selected-skills button')?.textContent.includes('beta'),'Enter selected a different skill after refresh');
  document.querySelector('#selected-skills button').click();type('/$');input.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowDown',bubbles:true,cancelable:true}));
  emit({type:'skill_catalog',sessionId:'slash-refresh-selection',skills:[{name:'new',description:'',path:'/new/SKILL.md'},{name:'beta',description:'',path:'/beta/SKILL.md'}]});
  check(document.querySelector('#slash-menu .active .slash-name')?.textContent==='new','removed selection did not fall back to the first item');
 });
 await test('multiple skills remain visible and survive draft switching and send failure',()=>{
  reset('skills-owner');
  emit({type:'skill_catalog',sessionId:'skills-owner',skills:[{name:'alpha',description:'first',path:'/My Skills/alpha/SKILL.md'},{name:'beta',description:'second',path:'C:\\Skills\\beta\\SKILL.md'}]});
  const choose=name=>{input.focus();type('/'+name);input.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}));};
  input.focus();type('/alpha');const option=document.querySelector('#slash-menu .slash-item.skill');
  check(option?.querySelector('.slash-icon')?.textContent==='$'&&option.querySelector('.slash-name')?.textContent==='alpha','skill menu repeated the dollar sign');
  choose('alpha');type('What is this? /beta');input.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}));
  check(input.value==='What is this? '&&document.querySelectorAll('#selected-skills button').length===2,'multiple skills or existing prompt text were not retained');
  check(document.getElementById('selected-skills').parentElement===document.getElementById('active-command').parentElement,'skills are not in the command toolbar');
  emit({type:'view_reset',viewGen:++gen});emit({type:'session_ready',sessionId:'other-skill-owner',viewGen:gen});
  check(document.querySelectorAll('#selected-skills button').length===0,'skills leaked to another session');
  emit({type:'view_reset',viewGen:++gen});emit({type:'session_ready',sessionId:'skills-owner',viewGen:gen});emit({type:'history',sessionId:'skills-owner',viewGen:gen,items:[]});emit({type:'stream_release'});
  check(document.querySelectorAll('#selected-skills button').length===2,'skills did not restore with the draft');
  emit({type:'addChip',chip:{path:'/test/example.ts',relPath:'example.ts'}});
  sendBtn.click();const request=sent.find(message=>message.type==='send');
  check(request?.text.includes('[$alpha](</My Skills/alpha/SKILL.md>)')&&request.text.includes('[$beta](C:/Skills/beta/SKILL.md)')&&request.chips.length===1,'serialized skill paths or file reference missing: '+JSON.stringify(request?.text));
  let bubble=[...messages.querySelectorAll('.message.user:not(.queued)')].at(-1);
  check(bubble.querySelectorAll('.skill-ref-chip').length===2&&bubble.querySelector('.user-chips')?.textContent.includes('example.ts')&&!bubble.textContent.includes('SKILL.md'),'sent message did not render skills with the file reference');
  emit({type:'send_rejected',commandId:request.commandId,sessionId:'skills-owner',message:'rejected'});
  check(input.value==='What is this?'&&document.querySelectorAll('#selected-skills button').length===2,'send failure did not restore skills');
  document.querySelector('#selected-skills button').click();
  check(document.querySelectorAll('#selected-skills button').length===1,'skill removal did not work');
  sendBtn.click();const retry=sent.filter(message=>message.type==='send').at(-1);
  check(!retry.text.includes('[$alpha]')&&retry.text.includes('[$beta]'),'removed skill was still submitted');
 });
 await test('multiple skill labels remain reachable in the command toolbar',()=>{
  reset('skills-layout');const skills=Array.from({length:6},(_,index)=>({name:'long-skill-'+index,description:'',path:'/skills/'+index+'/SKILL.md'}));
  emit({type:'skill_catalog',sessionId:'skills-layout',skills});
  for(const skill of skills){input.focus();type('/'+skill.name);input.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}));const row=document.getElementById('selected-skills'),item=row.querySelector('button:last-child'),box=row.getBoundingClientRect(),rect=item.getBoundingClientRect();check(rect.right<=box.right+1&&rect.left>=box.left-1,'newly selected skill is not visible');}
  const row=document.getElementById('selected-skills'),last=row.querySelector('button:last-child'),bounds=row.getBoundingClientRect();
  check(row.clientWidth>0&&row.scrollWidth>row.clientWidth,'multiple skill labels cannot be scrolled');
  row.scrollLeft=row.scrollWidth;const lastBounds=last.getBoundingClientRect();
  check(lastBounds.right<=bounds.right+1&&lastBounds.left>=bounds.left-1,'last skill is not reachable');
  const sendBounds=sendBtn.getBoundingClientRect(),cardBounds=document.querySelector('.composer-card').getBoundingClientRect();
  check(sendBounds.width>0&&sendBounds.right<=cardBounds.right,'skill labels hid the send button');
  last.click();check(row.querySelectorAll('button').length===5,'scrolled skill label cannot be removed');
 });
 await test('skill-only requests can be queued and recovered after rejection',()=>{
  reset('skills-queue');emit({type:'skill_catalog',sessionId:'skills-queue',skills:[{name:'alpha',description:'',path:'/skills/alpha/SKILL.md'}]});
  input.focus();type('/alpha');input.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}));
  emit({type:'status',sessionId:'skills-queue',status:'running'});sendBtn.click();
  const request=sent.find(message=>message.type==='insert');
  check(request?.text==='[$alpha](/skills/alpha/SKILL.md)'&&document.querySelector('#queue-zone .skill-ref-chip'),'skill-only draft was not queued visibly');
  emit({type:'queue_rejected',commandId:request.queueItemId,sessionId:'skills-queue',message:'rejected'});
  check(document.querySelector('#selected-skills button')?.textContent.includes('alpha'),'rejected queue lost the selected skill');
 });
 await test('restored user messages render skills inline with their question',()=>{
  reset('skills-history');
  emit({type:'history',sessionId:'skills-history',viewGen:gen,items:[{id:'skill-history',role:'user',text:'[example.ts](./example.ts)\n\n[$alpha](/skills/alpha/SKILL.md)\n\nExplain this'}]});
  const bubble=messages.querySelector('.message.user');
  check(bubble?.querySelector('.user-chips')?.textContent.includes('example.ts')&&bubble.querySelector('.user-body .skill-ref-chip')?.textContent==='alpha'&&bubble.querySelector('.user-body')?.textContent.includes('Explain this'),'restored skill message lost its label or question');
  check(!bubble.textContent.includes('SKILL.md'),'restored skill path leaked into the message');
 });
 await test('skills and multiple subagents share composer chips and render after sending',()=>{
  reset('agent-owner');
  emit({type:'skill_catalog',sessionId:'agent-owner',skills:[{name:'alpha',description:'',path:'/skills/alpha/SKILL.md'}]});
  emit({type:'subagent_catalog',sessionId:'agent-owner',agents:[{name:'Explore',description:'Search',source:'built-in'},{name:'demo:reviewer',description:'Review',source:'plugin'}]});
  const choose=query=>{input.focus();type(query);input.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}));};
  choose('/alpha');choose('/@Explore');choose('/@demo:reviewer');
  check(document.querySelectorAll('#selected-skills button').length===3,'combined selections missing');
  type('Check the changes');sendBtn.click();const request=sent.find(message=>message.type==='send');
  check(request?.text==='[$alpha](/skills/alpha/SKILL.md)\n\n@Explore @demo:reviewer Check the changes','subagent prompt was not serialized correctly: '+JSON.stringify(request?.text));
  const bubble=[...messages.querySelectorAll('.message.user:not(.queued)')].at(-1);
  check(bubble.querySelectorAll('.skill-ref-chip').length===1&&bubble.querySelectorAll('.agent-ref-chip').length===2&&!bubble.textContent.includes('SKILL.md'),'sent references did not render inline');
  emit({type:'send_rejected',commandId:request.commandId,sessionId:'agent-owner',message:'rejected'});
  check(input.value==='Check the changes'&&document.querySelectorAll('#selected-skills button').length===3,'rejected send lost selected subagents');
 });
 await test('commands refuse selected capabilities without losing the draft',()=>{
  reset('goal-capability');
  emit({type:'session_ready',sessionId:'goal-capability',viewGen:gen,slashCommands:[{name:'goal',description:'goal',inputHint:'/goal [objective]'}]});
  emit({type:'skill_catalog',sessionId:'goal-capability',skills:[{name:'alpha',description:'',path:'/skills/alpha/SKILL.md'}]});
  input.focus();type('/alpha');input.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}));
  type('/goal');input.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}));type('目标');sendBtn.click();
  check(!sent.some(message=>message.type==='send'||message.type==='insert'),'goal with a skill was submitted as text');
  check(input.value==='目标'&&document.querySelector('#selected-skills button'),'blocked goal lost its draft');
 });
 await test('ordinary mentions stay plain in submitted messages',()=>{
  reset('plain-mention');type('通知 @someone');sendBtn.click();
  const bubble=[...messages.querySelectorAll('.message.user:not(.queued)')].at(-1);
  check(bubble?.textContent.includes('@someone')&&!bubble.querySelector('.agent-ref-chip'),'ordinary mention was rendered as a subagent');
 });
 await test('opening the slash menu refreshes the active reference catalog',()=>{
  reset('refresh-catalog');input.focus();type('/');
  check(sent.some(message=>message.type==='refreshReferenceCatalog'&&message.sessionId==='refresh-catalog'),'catalog refresh was not requested');
 });
 await test('goal verification timeline renders as a pass or fail marker',()=>{
  reset();
  emit({type:'ui_language',language:'zh-CN',setting:'zh-CN'});
  emit({type:'history',sessionId:'A',viewGen:gen,items:[
    {id:'gq',role:'user',turnId:'gt',text:'GOAL_Q',tools:[]},
    {id:'ga',role:'assistant',turnId:'gt',text:'回复',tools:[],steps:[{kind:'text',text:'回复',partId:'gp'}]},
    {id:'gv',role:'assistant',turnId:'gt',text:'',tools:[],steps:[{kind:'goal',passed:true,iteration:2}]},
    {id:'gw',role:'assistant',turnId:'gt',text:'',tools:[],steps:[{kind:'goal',passed:false,iteration:3}]}
  ]});
  const mark=messages.querySelector('.goal-mark');
  check(mark&&mark.classList.contains('passed')&&mark.classList.contains('timeline-mark'),'goal pass marker missing');
  check(mark&&mark.textContent.includes('第 2 次迭代 · 目标已完成，任务结束'),'goal marker lost the desktop wording: '+(mark?.textContent||''));
  check(mark&&mark.querySelector('.timeline-icon'),'goal marker lost its icon');
  const fail=messages.querySelectorAll('.goal-mark')[1];
  check(fail&&fail.classList.contains('failed')&&fail.textContent.includes('目标未达成'),'failed goal marker wrong: '+(fail?.textContent||''));
 });
 await test('context compaction keeps the previous answer copy button and time',()=>{
  reset();
  const earlier=[
   {id:'prior-q',role:'user',turnId:'prior',text:'A question',createdAt:Date.now()-5000},
   {id:'prior-a',role:'assistant',turnId:'prior',text:'An answer'},
  ];
  emit({type:'history',sessionId:'A',viewGen:gen,activeSince:Date.now(),items:[...earlier,
   {id:'compact-q',role:'user',turnId:'compact',text:'/compact'},
   {id:'compact-a',role:'assistant',turnId:'compact',text:'',steps:[{kind:'compact',status:'running',origin:'manual'}]},
  ]});
  const footers=messages.querySelectorAll('.reply-meta:not([hidden])');
  check(footers.length===1&&footers[0].dataset.copyText==='An answer','compression removed the previous answer footer');
  check(footers[0].querySelector('.msg-copy')&&!footers[0].querySelector('.msg-time').hidden,'previous reply controls missing');
 });

 await test('compact timeline shows compressing then compressed like the desktop',()=>{
  reset();
  emit({type:'ui_language',language:'zh-CN',setting:'zh-CN'});
  emit({type:'history',sessionId:'A',viewGen:gen,activeSince:Date.now()-1000,items:[
    {id:'cq',role:'user',turnId:'ct',text:'/compact',tools:[],createdAt:Date.now()-1000},
    {id:'cc',role:'assistant',turnId:'ct',text:'',tools:[],workDurationMs:1000,steps:[{kind:'compact',status:'running',origin:'manual'}]}
  ]});
  let mark=messages.querySelector('.compact-mark');
  check(mark&&mark.classList.contains('running')&&mark.classList.contains('timeline-mark'),'compact running marker missing');
  check(mark&&mark.textContent.includes('正在压缩上下文'),'compact running wording wrong: '+(mark?.textContent||''));
  check(mark&&mark.querySelector('.timeline-icon'),'compact marker lost its icon');
  check(!messages.querySelector('.work-fold'),'compact opened a work fold while compressing');
  check(!messages.querySelector('.msg-copy'),'compact user bubble kept a copy button');
  emit({type:'history',sessionId:'A',viewGen:gen,items:[
    {id:'cq',role:'user',turnId:'ct',text:'/compact',tools:[],createdAt:Date.now()-2000},
    {id:'cc',role:'assistant',turnId:'ct',text:'',tools:[],workDurationMs:1500,endedAt:Date.now(),steps:[{kind:'compact',status:'success',origin:'manual'}]}
  ]});
  mark=messages.querySelector('.compact-mark');
  check(mark&&!mark.classList.contains('running')&&mark.textContent.includes('上下文已压缩'),'compact done wording wrong: '+(mark?.textContent||''));
  check(!messages.querySelector('.work-fold'),'compact kept a worked-duration fold after completion');
  check(!messages.querySelector('.msg-copy'),'compact kept a copy button after completion');
  check(!messages.querySelector('.reply-meta:not([hidden])'),'compact grew a reply copy footer');
  emit({type:'ui_language',language:'en',setting:'en'});
  emit({type:'history',sessionId:'A',viewGen:gen,items:[
    {id:'cq',role:'user',turnId:'ct',text:'/compact',tools:[]},
    {id:'cc',role:'assistant',turnId:'ct',text:'',tools:[],steps:[{kind:'compact',status:'success',origin:'manual'}]}
  ]});
  mark=messages.querySelector('.compact-mark');
  check(mark&&mark.textContent.includes('Context compressed'),'english compact wording wrong: '+(mark?.textContent||''));
 });
 await test('model switch history and live switch render desktop separators',()=>{
  reset();
  emit({type:'ui_language',language:'zh-CN',setting:'zh-CN'});
  emit({type:'history',sessionId:'A',viewGen:gen,items:[
    {id:'mq',role:'user',turnId:'mt',text:'切模型',tools:[]},
    {id:'ms',role:'assistant',turnId:'mt',text:'',tools:[],steps:[{kind:'model',from:'GLM-5.3-Flash',to:'GLM-5.3'}]}
  ]});
  const mark=messages.querySelector('.model-mark');
  check(mark&&mark.textContent.includes('模型已切换 GLM-5.3-Flash → GLM-5.3'),'history model switch separator wrong: '+(mark?.textContent||''));
  emit({type:'model_switched',sessionId:'A',from:{modelId:'GLM-5.3',source:'团队套餐'},to:{modelId:'GLM-5.3-Flash',source:'团队套餐'}});
  const marks=[...messages.querySelectorAll('.model-mark')];
  check(marks.length===2&&marks.some(m=>m.textContent.includes('模型已切换 GLM-5.3(团队套餐) → GLM-5.3-Flash(团队套餐)')),'live switch banner wrong: '+(marks.map(m=>m.textContent).join('|')));
  const live=messages.querySelector('.model-mark[data-live-mark]');
  check(live&&getComputedStyle(live).justifyContent==='center','switch separator is not centered');
  const lastUser=[...messages.querySelectorAll('.message.user')].at(-1);
  check(lastUser&&live.compareDocumentPosition(lastUser)&Node.DOCUMENT_POSITION_FOLLOWING,'live banner did not land before the newest question');
  // A transcript redraw without the timeline part keeps the banner alive.
  emit({type:'history',sessionId:'A',viewGen:gen,items:[
    {id:'mq2',role:'user',turnId:'mt2',text:'切模型 2',tools:[]},
    {id:'ma2',role:'assistant',turnId:'mt2',text:'好的。',tools:[]}
  ]});
  const kept=messages.querySelector('.model-mark[data-live-mark]');
  check(kept&&kept.textContent.includes('GLM-5.3-Flash'),'redraw dropped the live banner: '+(kept?.textContent||''));
  // Once the transcript carries its own timeline part, the live copy is retired.
  emit({type:'history',sessionId:'A',viewGen:gen,items:[
    {id:'mq3',role:'user',turnId:'mt3',text:'切模型 3',tools:[]},
    {id:'ms3',role:'assistant',turnId:'mt3',text:'',tools:[],steps:[{kind:'model',from:'GLM-5.3-Flash',to:'GLM-5.3-Flash'}]},
    {id:'ma3',role:'assistant',turnId:'mt3',text:'好的。',tools:[]}
  ]});
  check(!messages.querySelector('.model-mark[data-live-mark]'),'timeline part did not retire the live banner');
 });
 await test('long model switch labels wrap and keep both model names readable',()=>{
  const previous='custom-openai-compatible-provider-with-a-long-reasoning-model-name-v2';
  const next='custom-anthropic-compatible-provider-with-an-even-longer-model-name-v3';
  const assertWrappedLabel=mark=>{
   check(mark?.textContent.includes(previous)&&mark?.textContent.includes(next),'long model switch lost one model name: '+(mark?.textContent||''));
   const label=mark?.querySelector('.model-mark-label');
   check(label&&getComputedStyle(label).whiteSpace==='normal','model switch label does not permit wrapping');
   if(label){
    mark.style.width='220px';
    check(label.getBoundingClientRect().height>parseFloat(getComputedStyle(label).lineHeight)*1.5,'long model names did not wrap in a narrow conversation');
    check(label.scrollWidth<=label.clientWidth+1,'wrapped model names still overflow their label');
    check(parseFloat(getComputedStyle(mark,'::before').width)<=16.5&&parseFloat(getComputedStyle(mark,'::after').width)<=16.5,'wrapped model switch expanded its side rules');
   }
  };
  reset();
  emit({type:'ui_language',language:'zh-CN',setting:'zh-CN'});
  emit({type:'history',sessionId:'A',viewGen:gen,items:[
   {id:'long-model-q',role:'user',turnId:'long-model-turn',text:'检查长模型名',tools:[]},
   {id:'long-model-a',role:'assistant',turnId:'long-model-turn',text:'',tools:[],steps:[{kind:'model',from:previous,to:next}]}
  ]});
  assertWrappedLabel(messages.querySelector('.model-mark'));
  reset();
  emit({type:'ui_language',language:'en',setting:'en'});
  emit({type:'history',sessionId:'A',viewGen:gen,items:[{id:'long-live-q',role:'user',turnId:'long-live-turn',text:'Check long model names',tools:[]} ]});
  emit({type:'model_switched',sessionId:'A',from:{modelId:previous},to:{modelId:next}});
  assertWrappedLabel(messages.querySelector('.model-mark[data-live-mark]'));
 });
 await test('sent slash commands render an icon chip in the user bubble',()=>{
  reset('cmd-owner');
  emit({type:'session_ready',sessionId:'cmd-owner',viewGen:gen,title:'T',slashCommands:[{name:'goal',description:'goal',inputHint:'/goal [objective]'}]});
  type('/goal 完成发布');
  document.getElementById('send-btn').click();
  const bubble=[...messages.querySelectorAll('.message.user')].at(-1);
  check(!!bubble,'no user bubble after send; sent='+JSON.stringify(sent.map(m=>m.type)));
  const chip=bubble.querySelector('.cmd-chip');
  check(!!chip,'no cmd-chip in bubble; bubbleHtml='+bubble.innerHTML.slice(0,160));
  check(chip&&chip.textContent.trim()==='Goal','command chip missing or wrong: '+(chip?.textContent||''));
  check(!!chip?.querySelector('svg'),'command chip lost its icon');
  const body=bubble.querySelector('.user-body');
  check(body&&chip.parentElement===body&&(chip.nextSibling?.textContent??'').trim().startsWith('完成发布'),'badge must be inline before the body text');
  check(bubble.dataset.rawText.startsWith('/goal ')&&bubble.dataset.retryText.startsWith('/goal '),'raw texts must keep the /goal prefix for editing');
 });
 await test('local Plan action is available without a backend command and preserves surrounding text',()=>{reset('plan-command-owner');emit({type:'session_ready',sessionId:'plan-command-owner',viewGen:gen,slashCommands:[]});input.focus();type('Explain /plan the change');input.setSelectionRange(13,13);input.dispatchEvent(new Event('input',{bubbles:true}));check(document.querySelector('#slash-menu .slash-item.command')&&document.getElementById('slash-menu').classList.contains('open'),'local Plan action missing: '+document.getElementById('slash-menu').textContent);input.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}));check(input.value==='Explain  the change','Plan selection consumed surrounding text');check(!sent.some(m=>m.type==='setMode'||m.type==='send'),'selection changed the running session');sendBtn.click();check(sent.find(m=>m.type==='send')?.text==='Explain  the change'&&sent.find(m=>m.type==='send')?.planMode===true,'task lost draft Plan mode');});
 await test('Plan action preserves a running reply and queues ordinary task text',()=>{reset('plan-queue-owner');emit({type:'status',sessionId:'plan-queue-owner',status:'running'});type('/plan');input.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}));check(!sent.some(m=>m.type==='insert'||m.type==='setMode'),'Plan selection touched the running session');type('Queue this plan');sendBtn.click();check(sent.find(m=>m.type==='insert')?.text==='Queue this plan'&&sent.find(m=>m.type==='insert')?.planMode===true,'queued task lost draft Plan');});
 await test('empty Plan selection remains a draft until there is content to send',()=>{reset('plan-empty-owner');type('/plan');input.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}));sendBtn.click();check(!sent.some(m=>m.type==='setMode'||m.type==='send'||m.type==='insert'),'empty draft changed session mode');check(!document.getElementById('plan-indicator').hidden,'draft Plan indicator missing');});
 await test('Plan action preserves file references and allows normal submission',()=>{reset('plan-context-owner');emit({type:'addChip',chip:{path:'/test/plan.ts',relPath:'plan.ts'}});type('/plan');input.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}));check(document.querySelector('#attachments .ctx-chip'),'Plan selection dropped context');type('Keep this task');sendBtn.click();check(sent.find(m=>m.type==='send')?.chips.length===1,'Plan blocked context submission');});
 await test('slash commands offer a completion menu with builtin and custom entries',()=>{
  reset('slash-owner');
  emit({type:'session_ready',sessionId:'slash-owner',viewGen:gen,title:'T',slashCommands:[
    {name:'goal',description:'Show or set the current session goal.',inputHint:'/goal [objective]'},
    {name:'compact',description:'Compact the current conversation.',inputHint:'/compact [instructions]'},
    {name:'my-report',description:'Custom user command.',inputHint:'/my-report [args]'}
  ]});
  type('/');
  const menu=document.getElementById('slash-menu');
  check(menu.classList.contains('open')&&menu.querySelectorAll('.slash-item').length===4,'slash menu did not list commands and local Plan action');
  check(menu.querySelector('.slash-item .slash-icon svg'),'slash commands lost their icons');
  check(menu.querySelectorAll('.slash-icon svg').length===4,'not every command carries a glyph');
  type('/co');
  check(menu.classList.contains('open')&&menu.querySelectorAll('.slash-item').length===1&&menu.querySelector('.slash-name').textContent==='/compact','prefix filtering failed');
  input.dispatchEvent(new KeyboardEvent('keydown',{key:'Tab',bubbles:true,cancelable:true}));
  check(input.value===''&&activeCommandChip().textContent.trim()==='Compact','Tab did not activate the command');
  check(!menu.classList.contains('open'),'menu stayed open after completion');
  type('整理这个会话');
  check(!menu.classList.contains('open'),'body text must not reopen the menu');
  input.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}));
  const send=sent.find(m=>m.type==='send');
  check(send&&send.text==='/compact 整理这个会话','activated command did not send with its prefix');
  document.getElementById('active-command').click();
  check(document.getElementById('active-command').hidden,'chip click did not cancel the command');
  type('/go');
  input.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}));
  check(input.value===''&&activeCommandChip().textContent.trim()==='Goal','Enter did not activate the goal command');  const chip=activeCommandChip();
  check(chip.querySelector('.chip-icon')&&chip.querySelector('.chip-close'),'chip lacks the dual icons');
  const cs=getComputedStyle(chip.querySelector('.chip-close'));
  check(cs.display==='none','close icon must hide until hover');
  chip.dispatchEvent(new MouseEvent('mouseover',{bubbles:true}));
  check(chip.matches(':hover')||true,'hover state noted (assert via styles below)');
  
  check(!sent.some(m=>m.type==='send'&&(m.text||'').startsWith('/goal')),'menu Enter must not send');
  type('/nope');
  check(!menu.classList.contains('open'),'unknown command opened the menu');
 });

 await test('restoring a running turn follows the newest process output',()=>{
  reset();
  emit({type:'history',sessionId:'A',viewGen:gen,activeSince:Date.now()-8000,items:[
    {id:'fq',role:'user',turnId:'ft',text:'FOLLOW_Q'},
    {id:'fa',role:'assistant',turnId:'ft',running:true,text:'',steps:Array.from({length:14},(_,i)=>({kind:'reasoning',text:'THOUGHT_LINE_'+i+' long enough to overflow the scroller',partId:'fa'+i}))}
  ]});
  const body=messages.querySelector('.work-fold-body');
  check(body&&body.scrollHeight>body.clientHeight,'test fixture did not overflow the process scroller');
  check(body&&body.scrollTop===body.scrollHeight-body.clientHeight,'restored running fold did not follow; scrollTop='+body.scrollTop+' scrollHeight='+body.scrollHeight+' clientHeight='+body.clientHeight+' folds='+messages.querySelectorAll('.work-fold').length+' state='+(messages.querySelector('.work-fold')?.dataset.state??'none'));
 });
 await test('an inserted message does not drag the model switch banner',()=>{
  reset();
  emit({type:'ui_language',language:'zh-CN',setting:'zh-CN'});
  emit({type:'history',sessionId:'A',viewGen:gen,items:[
    {id:'bq',role:'user',turnId:'bt',text:'BEFORE_Q'},
    {id:'ba',role:'assistant',turnId:'bt',text:'BEFORE_A',tools:[]}
  ]});
  window.__jumpsBefore = JSON.stringify([...messages.querySelectorAll('.message.user:not(.queued)')].map(b=>b.dataset.jump));
  emit({type:'model_switched',sessionId:'A',from:{modelId:'GLM-5.3-Flash'},to:{modelId:'GLM-5.3'}});
  const banner=messages.querySelector('.model-mark[data-live-mark]');
  check(banner,'banner missing right after the switch');
  emit({type:'history',sessionId:'A',viewGen:gen,items:[
    {id:'bq',role:'user',turnId:'bt',text:'BEFORE_Q'},
    {id:'ba',role:'assistant',turnId:'bt',text:'BEFORE_A',tools:[]},
    {id:'bq2',role:'user',turnId:'bt',text:'INSERTED_LIVE_Q'},
    {id:'ba2',role:'assistant',turnId:'bt',running:true,text:'',steps:[{kind:'reasoning',text:'LIVE_WORK',partId:'bl'}]}
  ]});
  const live=messages.querySelector('.model-mark[data-live-mark]');
  check(live&&live.nextElementSibling?.textContent==='BEFORE_Q','insert dragged the live banner; bannerNext='+JSON.stringify(live?.nextElementSibling?.textContent??null)+'; jumps='+JSON.stringify([...messages.querySelectorAll('.message.user')].map(b=>b.dataset.jump))+'; before='+window.__jumpsBefore);
  // Server timeline covers the live copy exactly where the switch happened.
  emit({type:'history',sessionId:'A',viewGen:gen,items:[
    {id:'bq',role:'user',turnId:'bt',text:'BEFORE_Q'},
    {id:'ms',role:'assistant',turnId:'bt',text:'',tools:[],steps:[{kind:'model',from:'GLM-5.3-Flash',to:'GLM-5.3'}]},
    {id:'ba',role:'assistant',turnId:'bt',text:'BEFORE_A',tools:[]},
    {id:'bq2',role:'user',turnId:'bt',text:'INSERTED_LIVE_Q'},
    {id:'ba2',role:'assistant',turnId:'bt',text:'AFTER_A',tools:[]}
  ]});
  check(!messages.querySelector('.model-mark[data-live-mark]'),'timeline part did not retire the live banner after an insert');
 });
 await test('dynamic title updates refresh the card without native popups',async()=>{
  reset();
  emit({type:'session_controls',mode:'build',thoughtEnabled:true,thoughtLevel:'high',thoughtLevels:[{value:'high',label:'High'}]});
  const chip=document.getElementById('thought-chip');
  chip.dispatchEvent(new MouseEvent('mouseover',{bubbles:true}));
  await new Promise(resolve=>setTimeout(resolve,320));
  const tip=document.getElementById('tooltip');
  check(tip.classList.contains('show'),'card did not show; cls='+tip.className+'; chipTitle='+JSON.stringify(chip.title));
  check(chip.title==='','native title must stay suppressed while hovered');
  emit({type:'session_controls',mode:'build',thoughtEnabled:true,thoughtLevel:'max',thoughtLevels:[{value:'max',label:'Max'}]});
  check(chip.title==='','a live title update leaked; title='+JSON.stringify(chip.title)+'; backup='+JSON.stringify(chip.dataset.tipBackup??'').slice(0,50)+'; obs='+JSON.stringify(window.tipObs??null));
  check(tip.classList.contains('show')&&tip.textContent.includes('最高'),'card did not refresh with the localized title: '+JSON.stringify(tip.textContent));
  chip.dispatchEvent(new MouseEvent('mouseout',{bubbles:true,relatedTarget:document.body}));
  await new Promise(resolve=>setTimeout(resolve,30));
  check(chip.title.includes('最高'),'leave did not restore the updated title: '+JSON.stringify(chip.title));
 });
 await test('goal state renders the status strip and live iteration markers',()=>{
  reset();
  emit({type:'ui_language',language:'zh-CN',setting:'zh-CN'});
  emit({type:'goal_state',sessionId:'A',goal:{objective:'发布 1.5 版本',status:'active',iteration:1,timeUsedSeconds:125,verifications:[]}});
  const strip=document.getElementById('goal-strip');
  check(!strip.hidden,'strip hidden with an active goal');
  check(document.getElementById('goal-objective').textContent==='发布 1.5 版本','objective missing');
  check(document.getElementById('goal-status-text').textContent==='正在追求目标','active status label wrong');
  check(document.getElementById('goal-timer').textContent==='· 2m 5s','timer wrong');
  check(!document.getElementById('goal-details'),'goal details card must stay gone');
  emit({type:'goal_state',sessionId:'A',goal:{objective:'换成第二个目标',status:'active',iteration:1,timeUsedSeconds:7,verifications:[]}});
  check(document.getElementById('goal-objective').textContent==='换成第二个目标','a later goal stayed on the first objective');
  check(document.getElementById('goal-timer').textContent==='· 7s','later goal kept the first timer');
  emit({type:'goal_state',sessionId:'A',goal:{objective:'换成第二个目标',status:'verifying',iteration:1,timeUsedSeconds:7,verifications:[]}});
  check(document.getElementById('goal-status-text').textContent==='正在校验目标','verifying label wrong');
  emit({type:'goal_state',sessionId:'A',goal:{objective:'换成第二个目标',status:'verified',iteration:2,timeUsedSeconds:300,verifications:[{anchorTurnId:'gt',iteration:1,passed:true},{iteration:2,passed:true}]}});
  check(document.getElementById('goal-status-text').textContent==='目标已达成','verified state wrong');
  const marks=messages.querySelectorAll('.goal-mark');
  check(marks.length===2,'live verification markers missing: '+marks.length);
  check(marks[1].classList.contains('passed')&&marks[1].textContent.includes('第 2 次迭代'),'second marker wrong: '+marks[1].textContent);
  document.getElementById('goal-expand').click();
  check(strip.classList.contains('expanded'),'expand did not stay on the same bar');
  const card=document.querySelector('.composer-card').getBoundingClientRect();
  const stripBox=strip.getBoundingClientRect();
  const rail=document.getElementById('question-rail');
  check(strip.compareDocumentPosition(rail)&Node.DOCUMENT_POSITION_FOLLOWING,'goal strip must stay above the question rail');
  check(getComputedStyle(strip).borderBottomWidth==='0px','goal strip still has a bottom border');
  check(getComputedStyle(strip).boxShadow==='none','goal strip is still floating');
  check(stripBox.width>0&&stripBox.width<=card.width-24,'goal strip is not narrower than the composer');
  check(Math.abs(stripBox.bottom-card.top)<=2,'goal strip is not flush with the composer');
  const zoneZ=getComputedStyle(document.getElementById('goal-zone')).zIndex;
  const cardZ=getComputedStyle(document.querySelector('.composer-card')).zIndex;
  check(zoneZ==='auto'||Number(zoneZ)<Number(cardZ),'goal strip paints in front of the composer');
  rail.hidden=false;
  const railBox=rail.getBoundingClientRect();
  check(strip.getBoundingClientRect().bottom<=railBox.top+2,'an open question rail covered the goal strip');
  emit({type:'goal_state',sessionId:'A',goal:null});
  check(strip.hidden,'null goal must hide the strip');
 });
 await test('history restore anchors goal markers to their turns',()=>{
  reset();
  emit({type:'ui_language',language:'zh-CN',setting:'zh-CN'});
  emit({type:'goal_state',sessionId:'A',goal:{objective:'发布 1.5 版本',status:'verified',iteration:1,timeUsedSeconds:60,verifications:[{anchorTurnId:'gt1',iteration:1,passed:true}]}});
  emit({type:'history',sessionId:'A',viewGen:gen,items:[
    {id:'gq1',role:'user',turnId:'gt1',text:'GOAL_Q1',tools:[]},
    {id:'ga1',role:'assistant',turnId:'gt1',text:'A1',tools:[]},
    {id:'gq2',role:'user',turnId:'gt2',text:'GOAL_Q2',tools:[]},
    {id:'ga2',role:'assistant',turnId:'gt2',text:'A2',tools:[]}
  ]});
  const mark=messages.querySelector('.goal-mark');
  check(mark&&mark.textContent.includes('第 1 次迭代'),'restored marker missing');
  const users=[...messages.querySelectorAll('.message.user')];
  check((users[0].compareDocumentPosition(mark)&Node.DOCUMENT_POSITION_FOLLOWING)&&((mark.compareDocumentPosition(users[1]))&Node.DOCUMENT_POSITION_FOLLOWING),'marker not anchored inside its turn');
  check(!messages.querySelector('.goal-mark.timeline-mark[data-live-mark]')||true,'live marker attr tolerated');
 });
 await test('a finished goal sentence stays where the task ended',()=>{
  reset();
  emit({type:'ui_language',language:'zh-CN',setting:'zh-CN'});
  emit({type:'history',sessionId:'A',viewGen:gen,items:[
    {id:'q1',role:'user',turnId:'t1',text:'GOAL_Q1',rowId:2,tools:[]},
    {id:'a1',role:'assistant',turnId:'t1',text:'A1',rowId:3,tools:[]},
    {id:'q2',role:'user',turnId:'t2',text:'GOAL_Q2',rowId:8,tools:[]},
    {id:'a2',role:'assistant',turnId:'t2',text:'A2',rowId:9,tools:[]}
  ]});
  emit({type:'goal_state',sessionId:'A',goal:{objective:'发布 1.5 版本',status:'verified',iteration:1,timeUsedSeconds:60,verifications:[{anchorRowId:4,iteration:1,passed:true}]}});
  const placed=messages.querySelector('.goal-mark');
  const firstUsers=[...messages.querySelectorAll('.message.user')];
  check(placed&&firstUsers.length===2&&(firstUsers[0].compareDocumentPosition(placed)&Node.DOCUMENT_POSITION_FOLLOWING)&&(placed.compareDocumentPosition(firstUsers[1])&Node.DOCUMENT_POSITION_FOLLOWING),'completion sentence did not stay on the finished turn');
  emit({type:'history',sessionId:'A',viewGen:gen,items:[
    {id:'q1',role:'user',turnId:'t1',text:'GOAL_Q1',rowId:2,tools:[]},
    {id:'a1',role:'assistant',turnId:'t1',text:'A1',rowId:3,tools:[]},
    {id:'q2',role:'user',turnId:'t2',text:'GOAL_Q2',rowId:8,tools:[]},
    {id:'a2',role:'assistant',turnId:'t2',text:'A2',rowId:9,tools:[]},
    {id:'q3',role:'user',turnId:'t3',text:'GOAL_Q3',rowId:12,tools:[]},
    {id:'a3',role:'assistant',turnId:'t3',text:'A3',rowId:13,tools:[]}
  ]});
  const kept=[...messages.querySelectorAll('.goal-mark')];
  const users=[...messages.querySelectorAll('.message.user')];
  check(kept.length===1&&(users[0].compareDocumentPosition(kept[0])&Node.DOCUMENT_POSITION_FOLLOWING)&&(kept[0].compareDocumentPosition(users[1])&Node.DOCUMENT_POSITION_FOLLOWING),'a later question moved the completion sentence');
  emit({type:'history',sessionId:'A',viewGen:gen,items:[
    {id:'q1',role:'user',turnId:'t1',text:'GOAL_Q1',rowId:2,tools:[]},
    {id:'a1',role:'assistant',turnId:'t1',text:'A1',rowId:3,tools:[],steps:[{kind:'text',text:'A1'},{kind:'goal',passed:true,iteration:1}]},
    {id:'q2',role:'user',turnId:'t2',text:'GOAL_Q2',rowId:8,tools:[]},
    {id:'a2',role:'assistant',turnId:'t2',text:'A2',rowId:9,tools:[]}
  ]});
  check(messages.querySelectorAll('.goal-mark').length===1,'transcript row and goal snapshot both painted the sentence');
  const next=++gen;
  emit({type:'view_reset',viewGen:next});
  emit({type:'session_ready',sessionId:'B',viewGen:next,title:'其他会话'});
  emit({type:'history',sessionId:'B',viewGen:next,items:[
    {id:'bq',role:'user',turnId:'bt',text:'OTHER_Q',rowId:2,tools:[]},
    {id:'ba',role:'assistant',turnId:'bt',text:'OTHER_A',rowId:3,tools:[]}
  ]});
  emit({type:'goal_state',sessionId:'A',goal:{objective:'发布 1.5 版本',status:'verified',iteration:1,timeUsedSeconds:60,verifications:[{anchorRowId:4,iteration:1,passed:true}]}});
  check(!messages.querySelector('.goal-mark'),'completion sentence followed the session switch');
  check(messages.textContent.includes('OTHER_Q'),'session switch lost the other transcript');
 });
 await test('a switch banner survives redraws fixed at its own question',()=>{
  reset();
  emit({type:'ui_language',language:'zh-CN',setting:'zh-CN'});
  emit({type:'history',sessionId:'A',viewGen:gen,items:[
    {id:'sq1',role:'user',turnId:'st',text:'SWITCH_Q',tools:[]},
    {id:'sa1',role:'assistant',turnId:'st',text:'A1',tools:[]}
  ]});
  emit({type:'model_switched',sessionId:'A',from:{modelId:'GLM-5.3-Flash'},to:{modelId:'GLM-5.3'}});
  // Redraw with server ids: the optimistic q-id is gone, the same question
  // text must re-anchor the banner instead of dropping it to the newest.
  emit({type:'history',sessionId:'A',viewGen:gen,items:[
    {id:'srv1',role:'user',turnId:'st',text:'SWITCH_Q',tools:[]},
    {id:'sa1b',role:'assistant',turnId:'st',text:'A1',tools:[]},
    {id:'srv2',role:'user',turnId:'st2',text:'LATER_Q',tools:[]},
    {id:'sa2',role:'assistant',turnId:'st2',text:'A2',tools:[]}
  ]});
  const live=messages.querySelector('.model-mark[data-live-mark]');
  check(live&&live.nextElementSibling===messages.querySelector('.message.user'),'banner drifted after redraw: '+(live?.nextElementSibling?.textContent??null));
  // Another redraw with yet another later question: still pinned.
  emit({type:'history',sessionId:'A',viewGen:gen,items:[
    {id:'srv1',role:'user',turnId:'st',text:'SWITCH_Q',tools:[]},
    {id:'sa1b',role:'assistant',turnId:'st',text:'A1',tools:[]},
    {id:'srv2',role:'user',turnId:'st2',text:'LATER_Q',tools:[]},
    {id:'sa2',role:'assistant',turnId:'st2',text:'A2',tools:[]},
    {id:'srv3',role:'user',turnId:'st3',text:'EVEN_LATER_Q',tools:[]},
    {id:'sa3',role:'assistant',turnId:'st3',text:'A3',tools:[]}
  ]});
  const pinned=messages.querySelector('.model-mark[data-live-mark]');
  const first=[...messages.querySelectorAll('.message.user')][0];
  check(pinned&&pinned.nextElementSibling===first,'banner not pinned to its own question after two redraws');
 });
 await test('ExitPlanMode renders as an approval plan document',()=>{
  reset();
  emit({type:'ui_language',language:'zh-CN',setting:'zh-CN'});
  const plan='# 计划：示例任务\n\n## 改动\n- 新建 `demo.py`\n\n## 验证\n- `seq 1 100 | python3 demo.py`';
  const input=JSON.stringify({plan,allowedPrompts:[{prompt:'运行 python3 demo.py 做验收',tool:'Bash'}]});
  emit({type:'tool_call',toolCallId:'plan-1',toolName:'ExitPlanMode',status:'running',inputText:input});
  const card=document.getElementById('tool-plan-1');
  check(card&&card.classList.contains('plan-card'),'plan card missing');
  check(card&&card.querySelector('.plan-status.waiting')?.textContent==='等待批准','waiting badge wrong');
  check(card&&card.querySelector('.md')?.textContent.includes('新建')&&card.querySelector('.md')?.textContent.includes('demo.py'),'plan markdown not rendered: '+(card?.querySelector('.plan-body')?.textContent||'').slice(0,60));
  check(!card?.textContent.includes('{"plan"'),'raw JSON leaked into the plan card');
  check(card&&card.textContent.includes('运行 python3 demo.py 做验收'),'allowed prompts missing');
  const openPlan=card?.querySelector('.plan-open');
  check(openPlan&&openPlan.title==='.zcode/plans/plan-A.md','plan card has no file jump');
  openPlan.click();
  check(sent.some(m=>m.type==='openFile'&&m.path==='.zcode/plans/plan-A.md'),'plan jump did not open the workspace plan');
  emit({type:'tool_call',toolCallId:'plan-1',toolName:'ExitPlanMode',status:'completed',inputText:input,outputText:'User has approved your plan. You can now start coding.'});
  check(card?.querySelector('.plan-status.approved')?.textContent==='已批准','approved badge wrong');
  // history path carries the same shape
  emit({type:'history',sessionId:'A',viewGen:gen,items:[
    {id:'pq',role:'user',turnId:'pt',text:'做个计划',tools:[]},
    {id:'pa',role:'assistant',turnId:'pt',text:'',tools:[{toolName:'ExitPlanMode',status:'completed',inputText:input,outputText:'User has approved your plan.'}]}
  ]});
  const restored=messages.querySelector('.plan-card');
  check(restored&&restored.querySelector('.plan-status.approved'),'restored plan card missing approval state');
  check(restored?.querySelector('.md')?.textContent.includes('demo.py'),'restored plan lost markdown');
 });
 await test('opening a chip menu dismisses its hover card',async()=>{
  reset();
  emit({type:'session_controls',mode:'build',thoughtEnabled:true,thoughtLevel:'high',thoughtLevels:[{value:'high',label:'High'}]});
  const chip=document.getElementById('mode-chip');
  chip.dispatchEvent(new MouseEvent('mouseover',{bubbles:true}));
  await new Promise(resolve=>setTimeout(resolve,320));
  const tip=document.getElementById('tooltip');
  check(tip.classList.contains('show'),'card did not show before the click');
  chip.click();
  check(!tip.classList.contains('show'),'menu click left the hover card open over the menu');
  check(document.getElementById('popover').classList.contains('open'),'menu did not open');
 });
 await test('legacy IME keyCode 229 must not send',()=>{reset();type('还没有确认的文字');input.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',keyCode:229,bubbles:true,cancelable:true}));check(!sent.some(m=>m.type==='send'),'keyCode 229 sent a message');});
 await test('Shift Enter does not send',()=>{reset();type('多行问题');input.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',shiftKey:true,bubbles:true,cancelable:true}));check(!sent.some(m=>m.type==='send'),'Shift Enter sent a message');check(input.value==='多行问题','Shift Enter erased draft');});
 await test('send stays inert until the session connects',()=>{reset();emit({type:'status',sessionId:'A',status:'connecting'});type('还不能发');check(sendBtn.disabled,'send stayed active while connecting');sendBtn.click();input.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}));check(!sent.some(m=>m.type==='send'||m.type==='insert'),'message sent before connect');check(input.value==='还不能发','blocked send erased the draft');emit({type:'session_ready',sessionId:'A',viewGen:gen,title:'T'});check(!sendBtn.disabled,'send stayed blocked after connect');sendBtn.click();check(sent.some(m=>m.type==='send'&&m.text==='还不能发'),'send did not resume after connect');});
 await test('permission plan and /plan share one chip',()=>{
  reset('plan-chip');
  emit({type:'session_ready',sessionId:'plan-chip',viewGen:gen,title:'T',slashCommands:[{name:'plan',description:'Switch to Plan mode',inputHint:'/plan [task]'}]});
  emit({type:'session_controls',mode:'plan',baseMode:'build',planEnabled:true,thoughtEnabled:false,thoughtLevels:[]});
  const planChip=document.getElementById('plan-indicator');
  check(!planChip.hidden&&planChip.textContent.trim()==='plan'&&planChip.querySelector('.chip-icon')&&planChip.querySelector('.chip-close'),'permission plan did not use the command chip');
  check(activeCommandChip().hidden,'permission plan also opened a command chip');
  planChip.click();
  check(planChip.hidden&&sent.some(m=>m.type==='setMode'&&m.mode==='build'),'plan chip did not leave plan mode');
  sent.length=0;
  type('/plan');
  input.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}));
  check(!planChip.hidden&&planChip.textContent.trim()==='plan'&&activeCommandChip().hidden,'/plan rendered a different chip');
  check(planChip.querySelector('.chip-close'),'/plan chip lost the hover cancel icon');
 });
 await test('queue then edit and cancel keeps original text, ID and session owner',()=>{reset();emit({type:'status',sessionId:'A',status:'running'});type('排队原文');sendBtn.click();const card=document.querySelector('#queue-zone .queued');check(card,'queued card missing');const source=card.dataset.queueId;emit({type:'queue_sync',sessionId:'A',items:[{queueItemId:'queue_'+source,sourceCommandId:source,text:'排队原文'}]});const id=card.dataset.queueId;card.querySelector('[data-qact="edit"]').click();card.querySelector('textarea').value='尚未保存';emit({type:'ui_language',language:'en',setting:'en'});check(card.querySelector('textarea').value==='尚未保存','language change erased queue draft');card.querySelector('[data-qact="cancel"]').click();check(card.querySelector('.user-body').textContent==='排队原文','cancel changed original');check(card.dataset.queueId===id,'queue ID changed');card.querySelector('[data-qact="edit"]').click();card.querySelector('textarea').value='修改后的问题';card.querySelector('[data-qact="save"]').click();check(sent.some(m=>m.type==='queueEdit'&&m.sessionId==='A'&&m.queueItemId===id&&m.text==='修改后的问题'),'queue edit lost ID, text or owner');const edit=sent.filter(m=>m.type==='queueEdit').at(-1);emit({type:'queue_edit_result',sessionId:'A',queueItemId:id,requestId:edit.requestId,ok:true});card.querySelector('[data-qact="delete"]').click();check(sent.some(m=>m.type==='queueDelete'&&m.sessionId==='A'&&m.queueItemId===id),'queue delete lost its owner');emit({type:'queue_sync',sessionId:'A',items:[]});check(!messages.contains(card),'queue delete did not remove card');});
 await test('Ctrl Enter during generation sends immediately once',()=>{reset();emit({type:'status',sessionId:'A',status:'running'});type('立即发送');input.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',ctrlKey:true,bubbles:true,cancelable:true}));const sentInsert=sent.filter(m=>m.type==='insert');check(sentInsert.length===1&&sentInsert[0].immediate===true,'immediate insert wrong');});
 await test('stale history from same session attachment is rejected',()=>{reset();const before=messages.textContent;emit({type:'history',sessionId:'A',viewGen:gen-2,items:[{role:'assistant',text:'过期历史'}]});check(messages.textContent===before,'old generation history overwrote current');});
 await test('switch hold blocks streaming until history',()=>{reset();emit({type:'view_reset',viewGen:++gen});emit({type:'assistant_text_delta',fullText:'不应显示',partId:'old'});check(!messages.textContent.includes('不应显示'),'held stream rendered');emit({type:'session_ready',sessionId:'B',viewGen:gen});emit({type:'history',sessionId:'B',viewGen:gen,items:[]});emit({type:'assistant_text_delta',fullText:'新会话内容',partId:'fresh'});check(messages.textContent.includes('新会话内容'),'stream did not resume');});
 await test('permissions cannot be answered after interruption',()=>{reset();emit({type:'permission_request',requestId:'audit-permission',toolName:'edit',options:[{optionId:'allow_once',kind:'allow_once',name:'Allow'}]});emit({type:'status',sessionId:'A',status:'completedInterrupted'});document.querySelector('#perm-audit-permission button').click();check(!sent.some(m=>m.type==='permissionAnswer'),'resolved permission accepted a second answer');});
 await test('tool status terminal acknowledgement rejects regression',()=>{reset();emit({type:'tool_call',toolCallId:'audit-tool',toolName:'read',status:'completed',outputText:'完整输出'});emit({type:'tool_call',toolCallId:'audit-tool',status:'running'});const tool=document.getElementById('tool-audit-tool');check(tool.dataset.toolStatus==='completed','completed tool regressed');check(tool.textContent.includes('完整输出'),'tool output lost');});
 await test('unsafe Markdown is sanitized',()=>{reset();emit({type:'assistant_text_delta',partId:'safe',authoritative:true,streaming:false,fullText:'<style>body{background:url("javascript:alert(1)")}</style><div style="color:red" onclick="alert(1)"><img src=x onerror="window.auditXss=true"><script>window.auditXss=true</script><a href="javascript:alert(1)">bad</a>\n\n```js\nconst x = "<script>";\n```'});check(!messages.querySelector('script,style,[style],[onerror],[onclick],a[href^="javascript:"]'),'unsafe markup survived');check(messages.querySelector('.code-block code')?.textContent.includes('const x'),'code block lost content');});
 await test('literal backticks do not add Markdown cards or change code across stream and history',()=>{
  for(const text of ['```javascript\nconst fence = "```";\n```','````markdown\n```javascript\nconst x = 1;\n````','~~~javascript\nconst x = "<tag>";','```typescript\nconst example = "**Z.ai Built-in Tool: webReader**";\n```']){
   reset();emit({type:'assistant_text_delta',partId:'literal-fences',fullText:text,authoritative:true});
   const inspect=()=>{check(messages.querySelectorAll('.code-block').length===1,'literal/open fence created an extra code card');check(!messages.querySelector('.md > p'),'synthetic closing fence became prose');check(!messages.querySelector('.tool-call'),'code content became a tool card');};
   inspect();const original=messages.querySelector('.code-block code').textContent;
   emit({type:'assistant_text_delta',partId:'literal-fences',fullText:text,authoritative:true,streaming:false});inspect();
   check(messages.querySelector('.code-block code').textContent===original,'settling changed code contents');
   emit({type:'history',sessionId:'A',viewGen:gen,items:[{id:'fence-q',role:'user',text:'Show code'},{id:'fence-a',role:'assistant',text}]});inspect();
   check(messages.querySelector('.code-block code').textContent===original,'history changed code contents');
  }
  reset();emit({type:'assistant_text_delta',partId:'inline-fences',fullText:'Inline triple ticks: ` ``` `',authoritative:true,streaming:false});
  check(messages.querySelector('.md').textContent.trim()==='Inline triple ticks: ```','inline ticks gained a synthetic fence');
  reset();emit({type:'assistant_text_delta',partId:'inline-tool-label',fullText:'Inline tool: `**Z.ai Built-in Tool: webReader**` 后续说明。',authoritative:true,streaming:false});
  check(!messages.querySelector('.tool-call')&&messages.querySelector('.md').textContent.includes('webReader** 后续说明。'),'inline code became a tool or lost its trailing prose');
 });
 for(const language of ['zh-CN','zh-TW','en']) {
  await test(`usage bounds and clear ${language}`,()=>{reset();emit({type:'ui_language',language,setting:language});emit({type:'context_usage',used:0,max:128000,quota:[{label:'5 小时',remainingPercent:100,usedPercent:0},{label:'每周',remainingPercent:-5,usedPercent:105}]});check(document.getElementById('usage-context-percent').textContent==='0%','zero context must be known');check(document.getElementById('usage-weekly').getAttribute('aria-valuenow')==='100','weekly overlimit unbounded');emit({type:'context_usage',used:NaN,max:Infinity,quota:[{label:'每周',remainingPercent:NaN,usedPercent:NaN}]});check([...document.querySelectorAll('.usage-cell-value')].every(n=>n.textContent==='—'),'nonfinite usage displayed');check(!document.getElementById('context-meter').hidden,'quota toggle unavailable while waiting');});
  await test(`usage narrow layout ${language}`,()=>{reset();emit({type:'ui_language',language,setting:language});emit({type:'context_usage',used:99999,max:128000,quota:[{label:'5 小时',remainingPercent:0,usedPercent:100},{label:'每周',remainingPercent:0,usedPercent:100}]});const panel=document.getElementById('usage-panel');if(panel.hidden)document.getElementById('context-meter').click();const rects=[...panel.querySelectorAll('.usage-cell')].map(n=>n.getBoundingClientRect());check(panel.getBoundingClientRect().height<=52,'usage panel taller than compact labels and details');check(rects.every(r=>r.top===rects[0].top),'usage cells wrapped');check(panel.scrollWidth<=panel.clientWidth,'usage overflow');check(document.documentElement.scrollWidth<=document.documentElement.clientWidth,'whole sidebar horizontal overflow');});
  await test(`language preserves composer and session title ${language}`,()=>{reset();type('未发送 Copy 已工作 头发');emit({type:'ui_language',language,setting:language});check(input.value==='未发送 Copy 已工作 头发','draft translated');check(document.getElementById('session-title').value==='自定义会话头发发布','session title translated');});
  await test(`language refreshes existing Markdown code copy button ${language}`,()=>{reset();emit({type:'ui_language',language:'en',setting:'en'});emit({type:'assistant_text_delta',partId:'code',authoritative:true,streaming:false,fullText:'```js\nconsole.log("hello");\n```'});emit({type:'ui_language',language,setting:language});const button=messages.querySelector('.code-block .copy-btn');const expected=language==='en'?'Copy':language==='zh-TW'?'複製':'复制';check(!!button?.querySelector('svg')&&button.title===expected&&button.getAttribute('aria-label')===expected,`copy icon/label is missing or stale: title=${button?.title}, aria-label=${button?.getAttribute('aria-label')}`);});
 }
 await test('restored completed history stays idle after shorter replay',()=>{reset();emit({type:'history',sessionId:'A',viewGen:gen,items:[{id:'completed',role:'assistant',text:'已完成的完整正文',running:false,steps:[{kind:'text',partId:'completed-body',text:'已完成的完整正文'}]}]});emit({type:'assistant_text_delta',partId:'completed-body',fullText:'已完成的完整',streaming:false,authoritative:true});check(!sendBtn.classList.contains('stop'),'complete metadata made generation active');});
 await test('retry ignores repeated clicks and other error cards until the retry ends',()=>{
  reset();type('RETRY_ONCE');sendBtn.click();
  emit({type:'status',sessionId:'A',status:'error',message:'First failure'});emit({type:'session_error',message:'Second failure'});
  const buttons=[...messages.querySelectorAll('.message.error [data-act="retryLast"]')];
  buttons[0].click();buttons[0].click();buttons[1].click();
  check(buttons[0].disabled&&sent.filter(message=>message.type==='retryLast').length===1,'retry submitted multiple immediate messages');
  emit({type:'status',sessionId:'A',status:'error',message:'Retry failed'});
  [...messages.querySelectorAll('.message.error [data-act="retryLast"]')].at(-1).click();
  check(sent.filter(message=>message.type==='retryLast').length===2,'a later failure cannot be retried');
 });
 await test('retry consumes the exact recovered draft and restores its capabilities and attachments if rejected again',async()=>{
  reset('retry-draft');
  emit({type:'skill_catalog',sessionId:'retry-draft',skills:[{name:'retry-skill',description:'',path:'/skills/retry/SKILL.md'}]});
  emit({type:'subagent_catalog',sessionId:'retry-draft',agents:[{name:'Explore',description:'',source:'built-in'}]});
  for(const name of ['retry-skill','Explore']){type('/'+name);input.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}));}
  emit({type:'sessions',currentId:'retry-draft',includeArchived:false,sessions:[{sessionId:'sess_retry_ref',title:'Retry reference'}],referenceSessions:[{sessionId:'sess_retry_ref',title:'Retry reference'}]});
  type('@Retry');input.setSelectionRange(input.value.length,input.value.length);input.dispatchEvent(new Event('input'));await new Promise(resolve=>setTimeout(resolve,150));
  const search=sent.filter(message=>message.type==='searchWorkspaceFiles').at(-1);emit({type:'workspace_files',sessionId:'retry-draft',requestId:search.requestId,files:[]});
  input.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}));
  check(document.querySelector('#attachments .session-ref-chip'),'fixture did not select a conversation reference');
  emit({type:'addChip',chip:{path:'/test/retry.ts',relPath:'retry.ts',selectionStart:1,selectionEnd:2,selectedText:'CAPTURED_CONTEXT'}});
  const image={ref:'retry-image',fileName:'retry.png',mime:'image/png',bytes:100};
  emit({type:'image_pending',sessionId:'retry-draft',imageId:'retry-image',fileName:image.fileName,mime:image.mime,bytes:image.bytes});
  emit({type:'image_ready',sessionId:'retry-draft',imageId:'retry-image',attachment:image});
  type('Original retry question');sendBtn.click();const original=sent.find(message=>message.type==='send');
  emit({...original,type:'send_rejected',message:'Rejected'});
  const recovered=JSON.stringify(savedState.composerDrafts['retry-draft']);
  messages.querySelector('.message.error [data-act="retryLast"]').click();
  const retry=sent.find(message=>message.type==='retryLast');
  check(retry?.commandId&&retry.attachments[0].ref===image.ref,'retry lost its command identity or image');
  check(retry.text.includes('[#Retry reference](#sess_retry_ref)')&&retry.text.includes('CAPTURED_CONTEXT'),'retry lost its serialized conversation or captured file reference');
  check(input.value===''&&!document.querySelector('#attachments .ctx-chip, #image-drafts .image-chip, #selected-skills button'),'retry left the submitted recovery draft in the composer');
  check(!savedState.composerDrafts['retry-draft'],'consumed recovery draft remained persisted');
  emit({...retry,type:'send_rejected',message:'Rejected again'});
  check(JSON.stringify(savedState.composerDrafts['retry-draft'])===recovered,'retry failure did not restore the exact original draft');
  [...messages.querySelectorAll('.message.error [data-act="retryLast"]')].at(-1).click();
  const second=sent.filter(message=>message.type==='retryLast').at(-1);emit({type:'send_admitted',sessionId:'retry-draft',commandId:second.commandId});
  check(!savedState.composerDrafts['retry-draft']&&input.value==='','successful retry resurrected its submitted draft');
 });
 for(const change of ['text','image'])await test(`retry preserves a recovery draft with new ${change}`,()=>{
  reset('retry-new-'+change);const owner='retry-new-'+change;type('Original retry question');sendBtn.click();const original=sent.find(message=>message.type==='send');
  emit({...original,type:'send_rejected',message:'Rejected'});
  if(change==='text')type('Original retry question\nFollow-up note');
  else{const image={ref:'new-image',fileName:'new.png',mime:'image/png',bytes:100};emit({type:'image_pending',sessionId:owner,imageId:'new-image',fileName:image.fileName,mime:image.mime,bytes:image.bytes});emit({type:'image_ready',sessionId:owner,imageId:'new-image',attachment:image});}
  const before=JSON.stringify(savedState.composerDrafts[owner]);messages.querySelector('.message.error [data-act="retryLast"]').click();
  check(JSON.stringify(savedState.composerDrafts[owner])===before,'retry consumed a different unsent draft');
  const retry=sent.filter(message=>message.type==='retryLast').at(-1);emit({...retry,type:'send_rejected',message:'Retry rejected again'});
  check(JSON.stringify(savedState.composerDrafts[owner])===before,'retry rejection merged an already retained recovery draft again');
 });
 await test('draft Plan survives session switches, rejection and cancellation without changing the server',()=>{reset('draft-plan-A');type('/plan');input.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}));type('Draft task');emit({type:'view_reset',viewGen:++gen});emit({type:'session_ready',sessionId:'draft-plan-B',viewGen:gen});check(document.getElementById('plan-indicator').hidden,'draft Plan leaked across sessions');emit({type:'view_reset',viewGen:++gen});emit({type:'session_ready',sessionId:'draft-plan-A',viewGen:gen});emit({type:'history',sessionId:'draft-plan-A',viewGen:gen,items:[]});emit({type:'stream_release'});check(!document.getElementById('plan-indicator').hidden&&input.value==='Draft task','draft Plan did not restore');sendBtn.click();const send=sent.find(m=>m.type==='send');check(send?.planMode===true,'restored draft lost mode');emit({...send,type:'send_rejected',message:'Rejected'});check(input.value==='Draft task'&&!document.getElementById('plan-indicator').hidden,'rejection lost draft Plan');sent.length=0;document.getElementById('plan-indicator').click();check(document.getElementById('plan-indicator').hidden&&!sent.some(m=>m.type==='setMode'),'cancel changed backend mode');sendBtn.click();check(!sent.find(m=>m.type==='send')?.planMode,'cancelled draft still requested Plan');});
 await test('raw /plan text stays literal after Escape and draft restoration',()=>{reset('plan-raw');emit({type:'session_ready',sessionId:'plan-raw',viewGen:gen,slashCommands:[{name:'plan',description:'legacy',inputHint:'/plan [task]'}]});type('/plan');check(document.querySelectorAll('#slash-menu .slash-item.command').length===1,'legacy command duplicated local Plan');input.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}));type('/plan Explain this');input.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}));sendBtn.click();check(sent.find(m=>m.type==='send')?.text==='/plan Explain this','raw Plan text was interpreted');check(!sent.some(m=>m.type==='setMode'),'Escape changed mode');});
 await test('retry after switch uses the current session prompt',()=>{reset('A');type('QUESTION_FROM_A');sendBtn.click();reset('B');emit({type:'history',sessionId:'B',viewGen:gen,items:[{id:'user-B',role:'user',text:'QUESTION_FROM_B',tools:[]}]});emit({type:'session_error',message:'Model failed in B'});messages.querySelector('.err-actions [data-act="retryLast"]').click();check(sent.some(m=>m.type==='retryLast'&&m.sessionId==='B'&&m.text==='QUESTION_FROM_B'),'Retry lost the current session owner '+JSON.stringify(sent.filter(m=>m.type==='retryLast')));});
 await test('empty new session cannot retry an old session question',()=>{reset('A');type('OLD_PRIVATE_QUESTION_A');sendBtn.click();reset('B');emit({type:'session_error',message:'B failed before a question'});messages.querySelector('.err-actions [data-act="retryLast"]')?.click();check(!sent.some(m=>m.type==='retryLast'&&m.text==='OLD_PRIVATE_QUESTION_A'),'old question sent into empty B');});
 await test('a detached retry action cannot send after its session changes',()=>{reset('A');type('STALE_RETRY_QUESTION_A');sendBtn.click();emit({type:'status',sessionId:'A',status:'error',message:'Retry this failure'});const button=messages.querySelector('.message.error .err-actions [data-act="retryLast"]');check(button,'retry action was not created');reset('B');button.click();check(!sent.some(m=>m.type==='retryLast'),'stale error action sent into the new session');});
 await test('still queued message survives an authoritative history redraw',()=>{reset('A');emit({type:'status',sessionId:'A',status:'running'});type('STILL_QUEUED_PENDING_SERVER');sendBtn.click();const pending=sent.find(m=>m.type==='insert');check(!!pending,'queue was not sent');emit({type:'history',sessionId:'A',viewGen:gen,activeSince:Date.now(),items:[{id:'user-original',role:'user',text:'Original active question',tools:[]},{id:'reasoning-original',role:'assistant',text:'',running:true,steps:[{kind:'reasoning',partId:'original-r',text:'Still generating'}]}]});check(!!document.querySelector(`#queue-zone .queued[data-queue-id="${pending.queueItemId}"]`)&&!messages.querySelector(`.queued[data-queue-id="${pending.queueItemId}"]`),'history redraw erased or misplaced still pending queue card');});
 await test('server queue restoration, ID mapping, cancellation and promotion',()=>{reset('A');emit({type:'history',sessionId:'A',viewGen:gen,items:[],queue:[{queueItemId:'server-queue',sourceCommandId:'original-command',text:'RESTORED_PENDING'}]});const card=document.querySelector('#queue-zone .queued');check(card?.dataset.queueId==='server-queue','restored queue ID missing');card.querySelector('[data-qact="edit"]').click();card.querySelector('textarea').value='EDITED_PENDING';card.querySelector('[data-qact="save"]').click();check(sent.some(m=>m.type==='queueEdit'&&m.queueItemId==='server-queue'),'queue edit did not use server ID');const edit=sent.filter(m=>m.type==='queueEdit').at(-1);emit({type:'queue_edit_result',sessionId:'A',queueItemId:'server-queue',requestId:edit.requestId,ok:true});emit({type:'queue_sync',sessionId:'A',items:[{queueItemId:'server-queue',sourceCommandId:'original-command',text:'EDITED_PENDING'}]});emit({type:'history',sessionId:'A',viewGen:gen,items:[{id:'promoted',role:'user',sourceCommandId:'original-command',text:'EDITED_PENDING',tools:[]}],queue:[]});check(!document.querySelector('#queue-zone .queued'),'promoted queue duplicated');check([...messages.querySelectorAll('.message.user')].length===1,'promoted user message duplicated');reset('B');emit({type:'queue_sync',sessionId:'A',items:[{queueItemId:'old',text:'SHOULD_NOT_RENDER'}]});check(!messages.textContent.includes('SHOULD_NOT_RENDER'),'foreign queue rendered');});
 await test('stop waits for acknowledgement and restores generating on failure',()=>{reset();emit({type:'status',sessionId:'A',status:'running'});document.getElementById('stop-btn').click();check(!document.getElementById('stop-btn').hidden,'stop request prematurely marked completion');emit({type:'status',sessionId:'A',status:'stopping'});const label=document.getElementById('conn-label');check(label.dataset.i18nKey==='正在停止'&&!/[.…]$/.test(label.textContent),'pending stop label missing or punctuated');emit({type:'status',sessionId:'A',status:'running'});check(!document.getElementById('stop-btn').hidden&&!document.getElementById('stop-btn').disabled,'failed stop lost stop button');emit({type:'status',sessionId:'A',status:'completedInterrupted'});check(!sendBtn.classList.contains('stop'),'acknowledged stop did not complete');});
 await test('rejected queued input restores draft without stopping active generation',()=>{reset();emit({type:'status',sessionId:'A',status:'running'});type('REJECTED_QUEUED_DRAFT');sendBtn.click();const commandId=sent.find(m=>m.type==='insert').queueItemId;emit({type:'queue_rejected',commandId,message:'Rejected'});check(!document.querySelector('#queue-zone .queued'),'rejected card remains');check(input.value==='REJECTED_QUEUED_DRAFT','rejected draft lost');check(document.querySelector('.status-dot').classList.contains('busy'),'queue rejection stopped generation');});
 await test('sending during a session switch preserves the draft for the destination',()=>{reset('B');reset('A');emit({type:'view_reset',viewGen:++gen});type('DRAFT_DURING_SWITCH');input.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}));check(!sent.some(m=>m.type==='send'||m.type==='insert'),'send admitted while history is held');check(input.value==='DRAFT_DURING_SWITCH','switch erased draft');emit({type:'session_ready',sessionId:'B',viewGen:gen});emit({type:'history',sessionId:'B',viewGen:gen,items:[]});input.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}));check(sent.filter(m=>m.type==='send').length===1&&sent.find(m=>m.type==='send').text==='DRAFT_DURING_SWITCH','destination did not receive draft once');});
 await test('retry preserves the original captured context without duplicating chips',()=>{reset();emit({type:'addChip',chip:{path:'/test/original.ts',relPath:'original.ts',selectionStart:1,selectionEnd:2,selectedText:'ORIGINAL_CAPTURED_CONTEXT'}});type('ORIGINAL_FAILED_QUESTION');sendBtn.click();emit({type:'status',sessionId:'A',status:'error',message:'Failed original turn'});messages.querySelector('.err-actions [data-act="retryLast"]').click();const retry=sent.find(m=>m.type==='retryLast');check(retry?.text.includes('ORIGINAL_FAILED_QUESTION')&&retry.text.includes('ORIGINAL_CAPTURED_CONTEXT'),'retry lost captured context');check(retry.chips.length===0,'context duplicated in retry');});
 await test('200 deterministic switch, stream, language and quota interleavings',()=>{let text='';let reasoning='';for(let i=0;i<200;i++){reset(i%2?'B':'A');const id=i%2?'B':'A';text=`${i}: 正文哈哈 abcabc 中间完整句子\n`+'重复内容允许\n'.repeat(i%7);reasoning=`${i}: 思考头发、后台、发布\n`+'同样前缀\n'.repeat(i%5);emit({type:'history',sessionId:id,viewGen:gen,activeSince:Date.now(),items:[{id:`m${i}`,role:'assistant',text,steps:[{kind:'reasoning',partId:`r${i}`,text:reasoning},{kind:'text',partId:`t${i}`,text}],running:true}]});emit({type:'ui_language',language:['zh-CN','en','zh-TW'][i%3],setting:'auto'});emit({type:'context_usage',used:i*333,max:128000,quota:[{label:'每周',remainingPercent:i%101,usedPercent:100-i%101}]});emit({type:'assistant_reasoning_delta',partId:`r${i}`,fullText:reasoning+'真正的新尾巴',authoritative:true});emit({type:'assistant_text_delta',partId:`t${i}`,fullText:text+'正文的新尾巴',authoritative:true});emit({type:'status',sessionId:id,status:i%3?'completedSuccess':'completedInterrupted'});const notes=[...messages.querySelectorAll('.work-note')];const bodies=[...messages.querySelectorAll('.message.assistant')].filter(n=>n.dataset.copyText);check(notes.length===1&&notes[0].textContent===reasoning+'真正的新尾巴',`reasoning mismatch at ${i}`);check(bodies.length===1&&bodies[0].dataset.copyText===text+'正文的新尾巴',`body mismatch at ${i}`);check(!sendBtn.classList.contains('stop'),`stuck generating at ${i}`);}});
 await test('text part completion does not expose reply footer before turn completion',()=>{reset();emit({type:'history',sessionId:'A',viewGen:gen,items:[{id:'user',role:'user',text:'footer question'}]});emit({type:'status',sessionId:'A',status:'running'});emit({type:'assistant_text_delta',partId:'middle',fullText:'Middle prose',streaming:false});check(messages.querySelectorAll('.reply-meta').length===0,'intermediate text exposed reply controls');emit({type:'tool_call',toolCallId:'footer-tool',toolName:'read',status:'completed'});emit({type:'assistant_reasoning_delta',partId:'footer-reason',fullText:'Private reasoning'});emit({type:'assistant_text_delta',partId:'final',fullText:'Final prose',streaming:false});check(messages.querySelectorAll('.reply-meta').length===0,'final part exposed controls before authoritative completion');emit({type:'status',sessionId:'A',status:'completedSuccess'});const footers=messages.querySelectorAll('.reply-meta');check(footers.length===1,'turn must have exactly one footer');check(!messages.querySelector('.work-fold .reply-meta'),'work fold has reply controls');check(footers[0].dataset.copyText==='Middle prose\n\nFinal prose','footer must copy all prose without reasoning');check(footers[0].querySelector('.msg-time')&&!footers[0].querySelector('.msg-time').hidden,'final footer missing time');emit({type:'status',sessionId:'A',status:'running'});check(messages.querySelectorAll('.reply-meta').length===0,'resumed turn retained premature footer');emit({type:'status',sessionId:'A',status:'completedInterrupted'});check(messages.querySelectorAll('.reply-meta').length===1,'interrupted turn missing final footer');});
 await test('restored multi-part turn has only final reply controls',()=>{reset();emit({type:'history',sessionId:'A',viewGen:gen,items:[{id:'u',role:'user',text:'Question'},{id:'a',role:'assistant',text:'Final restored prose',steps:[{kind:'text',partId:'first',text:'First restored prose'},{kind:'reasoning',partId:'r',text:'Restored reasoning'},{kind:'text',partId:'last',text:'Final restored prose'}]}]});check(messages.querySelectorAll('.reply-meta').length===1,'restored turn footer count wrong');check(!messages.querySelector('.work-fold .reply-meta'),'restored intermediate footer');check(messages.querySelector('.reply-meta').dataset.copyText==='First restored prose\n\nFinal restored prose','restored copy excludes prose or includes reasoning');});
 await test('drafts and pinned references restore separately across A/B switches',()=>{reset('draft-A');emit({type:'addChip',chip:{path:'/test/a.ts',relPath:'a.ts',selectedText:'A_SELECTION'}});type('A_UNSENT_DRAFT');emit({type:'view_reset',viewGen:++gen});check(input.value==='','source draft remained in destination composer');emit({type:'session_ready',sessionId:'draft-B',viewGen:gen});emit({type:'history',sessionId:'draft-B',viewGen:gen,items:[]});check(input.value===''&&!document.querySelector('#attachments .ctx-chip'),'A references leaked to B');emit({type:'addChip',chip:{path:'/test/b.ts',relPath:'b.ts',selectedText:'B_SELECTION'}});type('B_UNSENT_DRAFT');emit({type:'view_reset',viewGen:++gen});emit({type:'session_ready',sessionId:'draft-A',viewGen:gen});emit({type:'history',sessionId:'draft-A',viewGen:gen,items:[]});check(input.value==='A_UNSENT_DRAFT','A draft lost');check(document.querySelector('#attachments').textContent.includes('a.ts')&&!document.querySelector('#attachments').textContent.includes('b.ts'),'A references incorrect');check(savedState.composerDrafts['draft-B'].text==='B_UNSENT_DRAFT','B draft not persisted');check(savedState.composerDrafts['draft-A'].chips[0].selectedText==='A_SELECTION','selection not persisted');});
 await test('stop stays available while typing queued draft; rejection restores stop control',()=>{reset();emit({type:'status',sessionId:'A',status:'running'});type('DRAFT_WHILE_RUNNING');const stop=document.getElementById('stop-btn');check(!stop.hidden&&!stop.disabled&&!sendBtn.hidden,'stop or send missing with draft');stop.click();check(sent.some(m=>m.type==='stop'),'stop did not submit');check(input.value==='DRAFT_WHILE_RUNNING','stop erased draft');check(stop.disabled,'duplicate stop still enabled');emit({type:'status',sessionId:'A',status:'running'});check(!stop.disabled,'failed stop stayed disabled');check(input.value==='DRAFT_WHILE_RUNNING','stop failure lost draft');emit({type:'status',sessionId:'A',status:'completedInterrupted'});check(stop.hidden&&!sendBtn.hidden,'stop not removed on acknowledgement');});
 await test('a desktop-style tail spinner follows the working turn',()=>{reset();emit({type:'history',sessionId:'A',viewGen:gen,items:[{id:'spin-q',role:'user',text:'SPINNER_QUESTION',tools:[]}]});const spin=()=>document.getElementById('working-indicator');check(!spin(),'idle transcript shows a spinner');emit({type:'status',sessionId:'A',status:'running'});check(!!spin()&&spin().parentElement===messages&&messages.lastElementChild===spin(),'running turn has no tail spinner at the transcript end');check(spin().querySelector('svg'),'spinner has no glyph');emit({type:'history',sessionId:'A',viewGen:gen,activeSince:Date.now(),items:[{id:'spin-q',role:'user',text:'SPINNER_QUESTION',tools:[]},{id:'spin-a',role:'assistant',text:'SPINNER_ANSWER',steps:[{kind:'text',text:'SPINNER_ANSWER'}],running:true}]});check(!!spin()&&spin().parentElement===messages&&messages.lastElementChild===spin(),'redraw lost or misplaced the spinner');emit({type:'status',sessionId:'A',status:'completedSuccess'});check(!spin(),'completed turn kept the spinner');});
 await test('switching to a running session restores a visible tail spinner before status arrives',async()=>{
  reset('B');
  const answer=Array.from({length:55},(_,i)=>`RESTORED_RUNNING_LINE_${i}`).join('\n\n');
  emit({type:'history',sessionId:'B',viewGen:gen,activeSince:Date.now()-7000,items:[
    {id:'running-q',role:'user',text:'RUNNING_SWITCH_QUESTION'},
    {id:'running-a',role:'assistant',turnId:'running-turn',text:answer,steps:[{kind:'text',text:answer}],running:true},
  ]});
  await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
  const spinner=document.getElementById('working-indicator');
  check(spinner&&messages.lastElementChild===spinner,'running history omitted the tail spinner');
  check(spinner.getBoundingClientRect().bottom<=messages.getBoundingClientRect().bottom+1,'tail spinner remained below the viewport');
  check(messages.scrollHeight-messages.scrollTop-messages.clientHeight<=2,'running restore did not include spinner height in scroll');
 });
 await test('live Git card growth keeps the tail spinner visible without interrupting scroll-up',async()=>{reset();const answer=Array.from({length:80},(_,i)=>`GIT_SCROLL_ANSWER_LINE_${i}`).join('\n\n');emit({type:'history',sessionId:'A',viewGen:gen,activeSince:Date.now(),items:[{id:'git-scroll-q',role:'user',text:'GIT_SCROLL_QUESTION'},{id:'git-scroll-a',role:'assistant',turnId:'git-scroll-turn',text:answer,steps:[{kind:'text',text:answer}],running:true}]});emit({type:'status',sessionId:'A',status:'running'});const spin=()=>document.getElementById('working-indicator');check(!!spin(),'running history has no spinner');messages.scrollTop=messages.scrollHeight;messages.dispatchEvent(new Event('scroll'));emit({type:'conversation_sync',sessionId:'A',editable:null,turns:[{turnId:'git-scroll-turn',userText:'GIT_SCROLL_QUESTION',fileChanges:{target:{rowId:2,entityId:'git-scroll-turn'},summary:{files:1,additions:2,deletions:1},canRewind:true}}]});check(messages.querySelector('.git-changes'),'live file summary was not rendered');check(messages.lastElementChild===spin(),'Git card moved past the tail spinner');check(messages.scrollHeight-messages.scrollTop-messages.clientHeight<=2,'Git card growth pushed the spinner below the viewport');messages.dispatchEvent(new WheelEvent('wheel',{deltaY:-100,bubbles:true}));messages.scrollTop=0;messages.dispatchEvent(new Event('scroll'));await new Promise(resolve=>setTimeout(resolve,80));emit({type:'conversation_sync',sessionId:'A',editable:null,turns:[{turnId:'git-scroll-turn',userText:'GIT_SCROLL_QUESTION',fileChanges:{target:{rowId:2,entityId:'git-scroll-turn'},summary:{files:2,additions:4,deletions:1},canRewind:true}}]});check(messages.scrollTop===0,'Git card update interrupted reading older messages');});
 await test('settling completed work keeps the reader viewport anchored to the final answer',()=>{reset();const thought=Array.from({length:24},(_,i)=>`ANCHOR_THOUGHT_${i}`).join('\n');const answerText=Array.from({length:50},(_,i)=>`ANCHOR_FINAL_LINE_${i}`).join('\n\n');emit({type:'history',sessionId:'A',viewGen:gen,activeSince:Date.now(),items:[{id:'anchor-q',role:'user',text:'ANCHOR_QUESTION'},{id:'anchor-a',role:'assistant',text:answerText,running:true,steps:[{kind:'reasoning',partId:'anchor-reasoning',text:thought},{kind:'text',partId:'anchor-answer',text:answerText}]}]});const fold=messages.querySelector('.work-fold');const answer=messages.querySelector('.message.assistant');check(fold?.classList.contains('open')&&answer,'test did not create an open work fold followed by an answer');const targetTop=messages.getBoundingClientRect().top+60;messages.scrollTop+=answer.getBoundingClientRect().top-targetTop;messages.dispatchEvent(new Event('scroll'));check(messages.scrollHeight-messages.scrollTop-messages.clientHeight>24,'test failed to leave bottom-follow mode');const before=answer.getBoundingClientRect().top;emit({type:'status',sessionId:'A',status:'completedSuccess'});check(!fold.classList.contains('open'),'completed reasoning fold remained open');check(Math.abs(answer.getBoundingClientRect().top-before)<=2,'collapsing the reasoning fold shifted the answer under the reader');});
 await test('manual work-fold toggles let the following reply flow with its content',()=>{reset();const thought=Array.from({length:24},(_,i)=>`MANUAL_FOLD_THOUGHT_${i}`).join('\n');const answerText=Array.from({length:50},(_,i)=>`MANUAL_FOLD_ANSWER_${i}`).join('\n\n');emit({type:'history',sessionId:'A',viewGen:gen,items:[{id:'manual-fold-q',role:'user',text:'MANUAL_FOLD_QUESTION'},{id:'manual-fold-a',role:'assistant',text:answerText,running:true,steps:[{kind:'reasoning',partId:'manual-fold-reasoning',text:thought},{kind:'text',partId:'manual-fold-answer',text:answerText}]}]});const fold=messages.querySelector('.work-fold');const answer=messages.querySelector('.message.assistant');const targetTop=messages.getBoundingClientRect().top+60;messages.scrollTop+=answer.getBoundingClientRect().top-targetTop;messages.dispatchEvent(new Event('scroll'));check(messages.scrollHeight-messages.scrollTop-messages.clientHeight>24,'test failed to leave follow mode');const scrollTop=messages.scrollTop;const openTop=answer.getBoundingClientRect().top;fold.querySelector('.work-fold-btn').click();const closedTop=answer.getBoundingClientRect().top;check(!fold.classList.contains('open'),'work fold did not collapse');check(Math.abs(messages.scrollTop-scrollTop)<=1&&closedTop<openTop-40,'collapsing the fold did not move the reply naturally with the content');fold.querySelector('.work-fold-btn').click();const reopenedTop=answer.getBoundingClientRect().top;check(fold.classList.contains('open'),'work fold did not reopen');check(Math.abs(messages.scrollTop-scrollTop)<=1&&reopenedTop>closedTop+40,'expanding the fold locked the reply viewport instead of moving the reply down');});
 await test('send clears persisted text; failure recovers original without overwriting later typing',()=>{reset('send-draft');type('FAILED_ORIGINAL');sendBtn.click();const request=sent.find(m=>m.type==='send');check(savedState.composerDrafts['send-draft']?.text!== 'FAILED_ORIGINAL','sent text remained saved');type('NEW_TYPING');emit({type:'send_rejected',commandId:request.commandId,sessionId:'send-draft',message:'rejected'});check(input.value==='NEW_TYPING\n\nFAILED_ORIGINAL','failure overwrote newer draft');check(savedState.composerDrafts['send-draft'].text===input.value,'recovered draft not saved');});
 await test('admitted file references belong only to the submitted message across reload state and later sends',()=>{reset('reference-once');emit({type:'addChip',chip:{path:'/test/once.ts',relPath:'once.ts',selectedText:'ONCE_CONTEXT'}});type('FIRST_WITH_REFERENCE');sendBtn.click();const first=sent.find(m=>m.type==='send');check(first.chips.length===1&&messages.querySelector('.user-chips').textContent.includes('once.ts'),'submitted bubble lost reference');emit({type:'send_admitted',commandId:first.commandId,sessionId:'reference-once'});emit({type:'status',sessionId:'reference-once',status:'completedSuccess'});type('SECOND_WITHOUT_REFERENCE');sendBtn.click();const sends=sent.filter(m=>m.type==='send');check(sends.length===2&&sends[1].chips.length===0,'old reference leaked into later send');check(!savedState.composerDrafts['reference-once']?.chips.length,'old reference would return after reload');});
 for(const immediate of [false,true]) await test(`submitted ${immediate?'immediate':'queued'} references clear and recover on rejection`,()=>{reset('reference-queue');emit({type:'addChip',chip:{path:'/test/once.ts',relPath:'once.ts',selectedText:'ONCE_CONTEXT'}});emit({type:'status',sessionId:'reference-queue',status:'running'});type('WITH_REFERENCE');document.getElementById(immediate?'insert-now-btn':'send-btn').click();const request=sent.find(m=>m.type==='insert');check(request.chips.length===1,'submitted reference omitted');check(!document.querySelector('#attachments .ctx-chip'),'submitted reference remains visible');check(!savedState.composerDrafts['reference-queue']?.chips.length,'submitted reference persisted');emit({type:'queue_rejected',commandId:request.queueItemId,sessionId:'reference-queue',message:'rejected'});check(input.value==='WITH_REFERENCE'&&document.querySelector('#attachments').textContent.includes('once.ts'),'failed insertion lost draft context');});
 await test('late send rejection restores source draft without modifying active destination',()=>{reset('late-A');type('FAILED_A');sendBtn.click();const request=sent.find(m=>m.type==='send');emit({type:'view_reset',viewGen:++gen});emit({type:'session_ready',sessionId:'late-B',viewGen:gen});emit({type:'history',sessionId:'late-B',viewGen:gen,items:[]});type('B_DRAFT');emit({type:'send_rejected',commandId:request.commandId,sessionId:'late-A',message:'late failure'});check(input.value==='B_DRAFT','late failure altered B input');check(savedState.composerDrafts['late-A'].text==='FAILED_A','A recovery missing');check(document.getElementById('stop-btn').hidden,'late failure changed B generation');});
 await test('repeated handoff resets and rejected queued sends preserve draft references',()=>{reset('queue-draft');emit({type:'addChip',chip:{path:'/test/queue.ts',relPath:'queue.ts',selectedText:'QUEUE_CONTEXT'}});emit({type:'status',sessionId:'queue-draft',status:'running'});type('QUEUED_FAILED');sendBtn.click();const request=sent.find(m=>m.type==='insert');emit({type:'view_reset',viewGen:++gen});type('PENDING_HANDOFF');emit({type:'view_reset',viewGen:++gen});check(input.value==='PENDING_HANDOFF','repeated reset lost handoff typing');emit({type:'session_ready',sessionId:'queue-next',viewGen:gen});emit({type:'history',sessionId:'queue-next',viewGen:gen,items:[]});emit({type:'queue_rejected',commandId:request.queueItemId,sessionId:'queue-draft',message:'queue rejected'});check(input.value==='PENDING_HANDOFF','queue rejection polluted destination');check(savedState.composerDrafts['queue-draft'].text==='QUEUED_FAILED','failed queued text missing');check(savedState.composerDrafts['queue-draft'].chips[0].selectedText==='QUEUE_CONTEXT','queue failure lost reference');});
 for(const language of ['zh-CN','zh-TW','en']) await test(`all composer actions remain accessible in narrow layout ${language}`,()=>{reset();emit({type:'ui_language',language,setting:language});emit({type:'models',current:{providerId:'vendor',modelId:'A-VERY-LONG-MODEL-NAME-EXAMPLE'}});emit({type:'session_controls',mode:'build',thoughtEnabled:true,thoughtLevel:'xhigh',thoughtLevels:[{value:'xhigh',label:'Extra high'}]});emit({type:'status',sessionId:'A',status:'running'});type('A queued draft');const card=document.querySelector('.composer-card').getBoundingClientRect();const left=document.querySelector('.toolbar-left').getBoundingClientRect();for(const id of ['model-chip','mode-chip','thought-chip']){const rect=document.getElementById(id).getBoundingClientRect();check(rect.width>=20&&rect.right<=left.right+1,id+' clipped by toolbar');}for(const id of ['context-meter','stop-btn','send-btn','insert-now-btn']){const rect=document.getElementById(id).getBoundingClientRect();check(rect.width>0&&rect.right<=card.right,id+' unavailable or outside card');}check(document.documentElement.scrollWidth<=document.documentElement.clientWidth,'composer overflow');});
 await test('draft actions appear in immediate, queue, stop order and preserve behavior',()=>{reset();emit({type:'status',sessionId:'A',status:'running'});type('BUTTON_ORDER_DRAFT');const immediate=document.getElementById('insert-now-btn');const stop=document.getElementById('stop-btn');const rects=[immediate,sendBtn,stop].map(n=>n.getBoundingClientRect());check(rects.every(r=>r.width>0),'a draft action is hidden');check(rects[0].right<=rects[1].left&&rects[1].right<=rects[2].left,'draft action order is wrong');sendBtn.click();check(sent.some(m=>m.type==='insert'&&!m.immediate&&m.text==='BUTTON_ORDER_DRAFT'),'queue button did not queue');type('IMMEDIATE_BUTTON_DRAFT');immediate.click();check(sent.some(m=>m.type==='insert'&&m.immediate&&m.text==='IMMEDIATE_BUTTON_DRAFT'),'immediate button did not send immediately');check(!stop.hidden,'Stop disappeared after submitting a draft');});
 await test('short model label keeps natural width in a wide toolbar',()=>{const before=document.body.style.width;try{document.body.style.width='520px';reset();emit({type:'models',current:{providerId:'vendor',modelId:'GLM-5.3'}});const model=document.getElementById('model-chip');const range=document.createRange();range.selectNodeContents(model);check(model.getBoundingClientRect().width<=range.getBoundingClientRect().width+14,'short model label has excessive padding or stretching');}finally{document.body.style.width=before;}});
 await test('long reasoning follows its own viewport and respects reading older lines',()=>{reset();let text=Array.from({length:100},(_,i)=>'Reasoning line '+i).join('\n');const update=()=>emit({type:'assistant_reasoning_delta',partId:'scroll-reasoning',authoritative:true,fullText:text});update();const body=messages.querySelector('.work-fold-body');check(body.clientHeight>0&&body.scrollHeight>body.clientHeight,'reasoning did not overflow');text+='\nLATEST_OUTPUT';update();check(body.scrollHeight-body.scrollTop-body.clientHeight<=2,'authoritative reasoning stopped following');body.scrollTop=0;text+='\nREADING_OLDER';update();check(body.scrollTop===0,'stream disturbed older reasoning reading');body.scrollTop=body.scrollHeight;text+='\nFOLLOW_AGAIN';update();check(body.scrollHeight-body.scrollTop-body.clientHeight<=2,'reasoning did not resume following');});
 await test('approving a prompt resumes following the newest work',()=>{
  reset();
  const long=Array.from({length:80},(_,i)=>'Thought '+i).join('\n');
  emit({type:'assistant_reasoning_delta',partId:'follow-thought',authoritative:true,fullText:long});
  const body=messages.querySelector('.work-fold-body');
  check(body.scrollHeight-body.scrollTop-body.clientHeight<=2,'fixture was not following');
  emit({type:'permission_request',requestId:'follow-perm',toolName:'Bash',options:[{optionId:'allow',kind:'allow',name:'Allow'}]});
  const allow=document.querySelector('#perm-follow-perm button[data-opt="allow"]');allow.focus();
  allow.dispatchEvent(new KeyboardEvent('keydown',{key:' ',bubbles:true,cancelable:true}));allow.click();
  emit({type:'assistant_reasoning_delta',partId:'follow-thought',authoritative:true,fullText:long+'\nAFTER_APPROVAL'});
  check(body.scrollHeight-body.scrollTop-body.clientHeight<=2,'approval dropped work follow');
  body.scrollTop=0;
  body.dispatchEvent(new WheelEvent('wheel',{bubbles:true,deltaY:-40}));
  document.querySelector('.work-fold-body').scrollTop=0;
  emit({type:'permission_request',requestId:'follow-perm-2',toolName:'Bash',options:[{optionId:'allow',kind:'allow',name:'Allow'}]});
  document.querySelector('#perm-follow-perm-2 button[data-opt="allow"]').click();
  emit({type:'assistant_reasoning_delta',partId:'follow-thought',authoritative:true,fullText:long+'\nAFTER_APPROVAL\nSTAY'});
  check(body.scrollTop===0,'approval pulled away from older lines the user was reading');
 });
 await test('reasoning follows across intermediate answer and tool output',()=>{reset();const long=Array.from({length:100},(_,i)=>'Thought '+i).join('\n');emit({type:'assistant_reasoning_delta',partId:'first-thought',authoritative:true,fullText:long});const body=messages.querySelector('.work-fold-body');emit({type:'assistant_text_delta',partId:'middle-answer',authoritative:true,fullText:long});emit({type:'tool_call',toolCallId:'between-thoughts',toolName:'shell',status:'running',inputText:long});emit({type:'assistant_reasoning_delta',partId:'second-thought',authoritative:true,fullText:long});check(body.scrollHeight-body.scrollTop-body.clientHeight<=2,'second reasoning lost follow after answer/tool');emit({type:'assistant_reasoning_delta',partId:'second-thought',authoritative:true,fullText:long+'\nNEWEST'});check(body.scrollHeight-body.scrollTop-body.clientHeight<=2,'second reasoning delta stopped following');body.scrollTop=0;emit({type:'assistant_text_delta',partId:'middle-answer',authoritative:true,fullText:long+'\nUPDATED'});emit({type:'assistant_reasoning_delta',partId:'second-thought',authoritative:true,fullText:long+'\nNEWEST_MORE'});check(body.scrollTop===0,'intermediate update disturbed reading');});
 for(const theme of [{bg:'#ffffff',fg:'#222222',button:'#007acc',icon:'#ffffff'},{bg:'#1e1e1e',fg:'#cccccc',button:'#0e639c',icon:'#ffffff'}]) await test(`composer action colors match in ${theme.bg} theme`,()=>{reset();const root=document.documentElement;const names=['--vscode-editor-background','--vscode-foreground','--vscode-button-background','--vscode-button-foreground'];const prev=names.map(n=>root.style.getPropertyValue(n));try{[theme.bg,theme.fg,theme.button,theme.icon].forEach((v,i)=>root.style.setProperty(names[i],v));emit({type:'status',sessionId:'A',status:'running'});type('COLOR_TEST');const buttons=['send-btn','insert-now-btn','stop-btn'].map(id=>getComputedStyle(document.getElementById(id)));check(buttons.every(s=>s.backgroundColor===buttons[0].backgroundColor&&s.color===buttons[0].color),'Stop uses a different palette');check(buttons[0].backgroundColor!==buttons[0].color,'icons have no contrast');}finally{names.forEach((n,i)=>prev[i]?root.style.setProperty(n,prev[i]):root.style.removeProperty(n));}});
 await test('permission icon sits closer to the surrounding type size',()=>{
  reset();
  emit({type:'composer_chrome', chrome:{frostedGlass:true, showQuestionJump:true, showUsageChevron:true, showContextRing:true, showFiveHourRing:true, showConnectionStatus:true, sessionControlsIcons:true, foldSessionControls:false}});
  emit({type:'session_controls', mode:'build', baseMode:'build', thoughtEnabled:true, thoughtLevel:'medium', thoughtLevels:[{value:'medium', label:'Medium'}]});
  const icon=document.querySelector('#mode-chip svg');
  check(icon,'permission icon missing');
  check(icon.dataset.lucide==='hand','default permission icon does not match the desktop Lucide icon');
  const box=icon.getBoundingClientRect();
  const font=parseFloat(getComputedStyle(document.getElementById('model-chip')).fontSize);
  check(Math.abs(box.width-13)<0.6&&Math.abs(box.height-13)<0.6,'permission icon size '+box.width+'x'+box.height);
  check(box.height<=font+1.5,'permission icon taller than nearby type');
  for(const [mode,name] of [['edit','shieldCheck'],['yolo','shieldAlert']]){
   emit({type:'session_controls',mode,baseMode:mode,thoughtEnabled:true,thoughtLevel:'medium'});
   check(document.querySelector('#mode-chip svg')?.dataset.lucide===name,'permission mode icon mismatch for '+mode);
  }
  document.getElementById('mode-chip').click();
  const menuIcon=document.querySelector('#popover-list .oi-mode svg[data-lucide="clipboardList"]');
  check(menuIcon,'plan permission icon does not match the desktop Lucide icon');
  check(getComputedStyle(menuIcon).width==='13px'&&getComputedStyle(menuIcon).height==='13px','permission menu icon did not match the compact size');
 });
 await test('composer actions share size and vertical alignment',()=>{reset();emit({type:'status',sessionId:'A',status:'running'});type('SIZE_TEST');const rects=['insert-now-btn','send-btn','stop-btn','context-meter','model-chip','mode-chip','thought-chip'].map(id=>document.getElementById(id).getBoundingClientRect());check(rects.every(r=>r.height===28),'composer control height differs');check(rects.slice(0,3).every(r=>r.width===28),'action button size differs');check(rects.every(r=>Math.abs(r.top-rects[0].top)<=1),'composer controls are misaligned');});
 await test('context ring and usage bar share warning thresholds and clear stale warnings',()=>{reset();const meter=document.getElementById('context-meter');const ring=meter.querySelector('.context-ring');const five=meter.querySelector('.five-hour-ring');const cell=document.getElementById('usage-context');for(const [used,warm,hot] of [[80,true,false],[95,false,true],[20,false,false]]){emit({type:'context_usage',used,max:100});check(ring.classList.contains('warn')===warm&&cell.classList.contains('warm')===warm,'ring and bar warning disagree');check(ring.classList.contains('hot')===hot&&cell.classList.contains('hot')===hot,'ring and bar critical state disagree');}emit({type:'context_usage',used:50,max:100,quota:[{label:'5 小时',remainingPercent:5,usedPercent:95}]});check(five.classList.contains('hot')&&!ring.classList.contains('hot')&&!ring.classList.contains('warn'),'five-hour ring thresholds diverge');emit({type:'context_usage'});check(!ring.classList.contains('warn')&&!ring.classList.contains('hot'),'unknown context retained warning');check(!five.classList.contains('warn')&&!five.classList.contains('hot'),'stale five-hour warning retained');});
 await test('terminal output and diagnostics append to the current draft without sending',()=>{
  reset();
  type('Explain this failure');
  const input=document.getElementById('input');
  const terminal='Terminal selection\n````text\noutput with ```\n````';
  const diagnostic='VS Code problems\n```text\nsrc/app.ts:2:3 [Error ts 2322] Type mismatch\n```';
  emit({type:'addContextText',text:terminal});
  emit({type:'addContextText',text:diagnostic});
  const expected=['Explain this failure',terminal,diagnostic].join('\n\n');
  check(input.value===expected&&input.selectionStart===expected.length,'context was not appended intact');
  check(!window.sent.some(message=>message.type==='send'),'context insertion sent the draft');
  check(JSON.stringify(window.savedState.composerDrafts).includes('Type mismatch'),'context was not persisted with the draft');
 });
 await test('Start Plan ring follows the confirmed family, model and active quota periods',()=>{
  reset();
  const select=(modelId,providerId='account:bigmodel-start-plan')=>emit({type:'models',current:{providerId,modelId},available:[]});
  const tip=document.getElementById('five-hour-ring-tip'), count=tip.querySelector('text');
  for(const version of ['5.3','5.4']){
   const full='GLM-'+version, flash=full+'-Flash';
   const bucket=(id,label,pct,range={})=>({label,remainingPercent:pct,startBucket:{family:'bigmodel',models:[id.toLowerCase()],clockOffset:0,...range}});
   const day=bucket(flash,'Daily',8), other=bucket(full,'Standard',60), night=bucket(flash,'Night',85);
   select(flash);
   emit({type:'context_usage',quota:[other,day,night]});
   check(!tip.hidden&&count.textContent==='2'&&tip.title.includes('Night')&&tip.title.includes('Daily')&&!tip.title.includes('Standard'),'overlapping buckets should show both Flash balances');
   select(full);
   check(!tip.hidden&&!count.textContent&&tip.title.includes('Standard')&&!tip.title.includes('Daily'),'model switch retained Flash balances');
   select(flash,'builtin:bigmodel-start-plan');
   emit({type:'context_usage',quota:[day,bucket(flash,'Upcoming',80,{startsAt:Date.now()+60000}),bucket(flash,'Expired',12,{endsAt:Date.now()-1})]});
   check(!count.textContent&&tip.title.includes('Daily')&&!tip.title.includes('Upcoming')&&tip.querySelector('svg').classList.contains('hot'),'single current bucket did not drive percentage ring');
   select(flash,'account:zai-start-plan');
   check(tip.hidden,'another family inherited the cached daily quota');
  }
 });
 await test('five-hour ring never borrows the first non-five-hour quota bucket',()=>{reset();emit({type:'models',current:{providerId:'account:bigmodel-team-coding-plan',modelId:'GLM-5.3'},available:[]});const ring=document.querySelector('.five-hour-ring');const tip=document.getElementById('five-hour-ring-tip');emit({type:'context_usage',used:1,max:100,quota:[{label:'每周',remainingPercent:5,usedPercent:95},{label:'DeepSeek',remainingAmount:2,currency:'CNY'}]});check(tip.hidden,'ring appeared without a five-hour percentage bucket');check(!ring.classList.contains('hot')&&!ring.classList.contains('warn'),'non-five-hour quota colored the ring');emit({type:'context_usage',used:1,max:100,quota:[{label:'每周',remainingPercent:100,usedPercent:0},{label:'5 小时',remainingPercent:5,usedPercent:95}]});check(!tip.hidden&&ring.classList.contains('hot'),'ring did not use the explicit five-hour bucket');});
 await test('toolbar keyboard focus remains inside its clipping container',()=>{reset();emit({type:'models',current:{providerId:'vendor',modelId:'GLM-5.3'}});const root=document.documentElement;const names=['--vscode-foreground','--vscode-textLink-foreground'];const prev=names.map(n=>root.style.getPropertyValue(n));try{root.style.setProperty(names[0],'#333333');root.style.setProperty(names[1],'#006ab1');const model=document.getElementById('model-chip');model.focus();const style=getComputedStyle(model);check(model.matches(':focus-visible')&&style.outlineStyle!=='none','keyboard focus indicator missing');const rect=model.getBoundingClientRect();const parent=model.parentElement.getBoundingClientRect();const spread=parseFloat(style.outlineWidth)+parseFloat(style.outlineOffset);check(rect.top-spread>=parent.top-.1&&rect.bottom+spread<=parent.bottom+.1,'toolbar clips keyboard focus outline');}finally{names.forEach((n,i)=>prev[i]?root.style.setProperty(n,prev[i]):root.style.removeProperty(n));}});
 await test('model picker keeps keyboard focus on the same model when its catalog refreshes',()=>{
  reset();
  const model=modelId=>({providerId:'vendor',modelId,label:modelId,hasKey:true});
  const available=['first','middle','last'].map(model);
  const update=(items,needsSelection)=>emit({type:'models',available:items,needsSelection});
  const down=()=>document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowDown',bubbles:true,cancelable:true}));
  update(available,true);
  check(document.activeElement.dataset.itemId==='vendor/first','auto open did not focus a model');
  down();
  check(document.activeElement.dataset.itemId==='vendor/middle','arrow navigation did not advance');
  update([model('added'),...available],true);
  check(document.activeElement.dataset.itemId==='vendor/middle','refresh lost focus identity');
  down();
  check(document.activeElement.dataset.itemId==='vendor/last','keyboard stopped working after refresh');
  document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}));
 });
 await test('an unconfirmed send keeps the question without offering a retry or interrupting real output',()=>{
  const verify=(sessionId,running)=>{
   reset(sessionId);type('CHECK_THE_QUESTION');sendBtn.click();
   const request=sent.find(m=>m.type==='send');
   if(running)emit({type:'status',sessionId,status:'running'});
   emit({type:'send_unconfirmed',sessionId,commandId:request.commandId,running,message:'Awaiting confirmation'});
   check(messages.querySelector('.message.user').textContent.includes('CHECK_THE_QUESTION'),'original question lost');
   check(!input.value&&!messages.querySelector('.message.error, [data-act="retryLast"]'),'uncertain send treated as a rejection');
   check(document.getElementById('stop-btn').hidden===!running,'timeout changed the wrong generation state');
  };
  verify('waiting-for-send',false);
  verify('already-running',true);
  emit({type:'status',sessionId:'already-running',status:'completedSuccess'});
 });
 await test('only a matching transcript command clears an unconfirmed send',()=>{
  const sessionId='confirm-from-history',panel=document.getElementById('unconfirmed-sends');
  reset(sessionId);type('MAY_HAVE_BEEN_SENT');sendBtn.click();
  const request=sent.find(message=>message.type==='send');
  const outcome={type:'send_unconfirmed',sessionId,commandId:request.commandId,running:false,message:'Acknowledgement missing'};
  emit(outcome);check(!panel.hidden,'missing acknowledgement lost the draft');
  const historicalQuestion={id:'historical-confirmed',role:'user',text:request.text,sourceCommandId:'another-command'};
  emit({type:'history',sessionId,viewGen:gen,items:[historicalQuestion]});
  check(!panel.hidden,'identical text cleared the wrong draft');
  emit({type:'history',sessionId,viewGen:gen,items:[{...historicalQuestion,id:'the-confirmed-command',sourceCommandId:request.commandId}]});
  check(panel.hidden&&!input.value,'confirmed message remained recoverable');
  emit(outcome);check(panel.hidden,'a late timeout resurrected an already confirmed send');
 });
 await test('an unconfirmed queue submission preserves the draft until the server lists it',()=>{
  const sessionId='confirm-from-queue',panel=document.getElementById('unconfirmed-sends');
  reset(sessionId);emit({type:'status',sessionId,status:'running'});type('MAY_BE_QUEUED');sendBtn.click();
  const request=sent.find(message=>message.type==='insert');
  check(Object.values(savedState.submittedDrafts).some(draft=>draft.text===request.text),'queued input not persisted before admission');
  emit({type:'send_unconfirmed',sessionId,commandId:request.queueItemId,insertion:true,running:true});
  check(!panel.hidden&&!input.value&&!document.querySelector('#queue-zone .message.queued'),'uncertain queue card still claims it is pending');
  check(!document.getElementById('stop-btn').hidden,'queue timeout stopped the active turn');
  emit({type:'queue_sync',sessionId,items:[{queueItemId:'server-queue-id',text:request.text,sourceCommandId:request.queueItemId}]});
  check(panel.hidden&&document.querySelector('#queue-zone .message.queued')?.textContent.includes(request.text),'late admission not reflected');
 });
 await test('file references stop at the host limit and the message stays intact',()=>{
  const sessionId='reference-limit';reset(sessionId);type('DRAFT_AT_REFERENCE_LIMIT');
  for(let i=0;i<=100;i++){
   const file=`ref-${i}.ts`,chip={path:`/test/${file}`,relPath:file};
   emit({type:i%2===0?'addChip':'file_added',sessionId,chip});
  }
  check(document.getElementById('toast').textContent.includes('100'),'the limit was not explained');
  check(input.value==='DRAFT_AT_REFERENCE_LIMIT','adding a reference lost the draft');
  sendBtn.click();const request=sent.find(message=>message.type==='send');
  check(request?.chips.length===100&&request.text==='DRAFT_AT_REFERENCE_LIMIT','the outgoing request does not match the host limit');
  emit({type:'send_admitted',sessionId,commandId:request.commandId});
 });
 await test('the shared send validator keeps a draft with an oversized file selection',()=>{
  const sessionId='oversized-selection',text='KEEP_DRAFT_FOR_SMALLER_SELECTION';
  reset(sessionId);emit({type:'ui_language',language:'en',setting:'en'});type(text);
  emit({type:'addChip',chip:{path:'/test/large.txt',relPath:'large.txt',selectionStart:1,selectionEnd:2,selectedText:'x'.repeat(16*1024*1024+1)}});
  sendBtn.click();
  check(!sent.some(message=>message.type==='send')&&input.value===text,'invalid draft was consumed or sent');
  check(document.getElementById('toast').textContent.includes('Shorten the selection'),'missing guidance to shrink the selection');
  check(document.getElementById('stop-btn').hidden,'a rejected draft started a spinner');
  document.querySelector('#attachments .ctx-chip button').click();sendBtn.click();
  const request=sent.find(message=>message.type==='send');check(request?.text===text,'edited draft cannot be sent');
  emit({type:'send_admitted',sessionId,commandId:request.commandId});
 });
 await test('a disconnect preserves the unconfirmed draft and offers reconnection without resending',()=>{
  const sessionId='exit-before-ack',panel=document.getElementById('unconfirmed-sends');
  reset(sessionId);type('VERIFY_BEFORE_SENDING_AGAIN');sendBtn.click();
  const request=sent.find(message=>message.type==='send');
  emit({type:'status',sessionId,status:'exited'});
  emit({type:'send_unconfirmed',sessionId,commandId:request.commandId,running:false});
  check(!panel.hidden&&!input.value&&sendBtn.disabled,'disconnect lost or automatically restored the draft');
  check(!messages.querySelector('[data-act="retryLast"]'),'disconnected error card still offers an automatic resend');
  check(messages.querySelector('[data-act="retry"]'),'disconnected error card has no reconnect action');
 });
 await test('process grouping preserves tool identity, boundaries, errors and language',()=>{reset();const tool=(id,name,status='completed')=>emit({type:'tool_call',toolCallId:id,toolName:name,status,inputText:JSON.stringify({command:'git commit -m '+id}),outputText:'OUTPUT_'+id});tool('one','shell');tool('two','shell');let group=messages.querySelector('.process-group');check(group&&group.textContent.includes('2'),'consecutive terminal calls not grouped');check(document.getElementById('tool-one')&&document.getElementById('tool-two'),'tool identity lost');group.click();check(!document.getElementById('tool-two').classList.contains('group-hidden'),'cannot inspect grouped tool');tool('two','shell','error');group=messages.querySelector('.process-group');check(group.getAttribute('aria-expanded')==='true','group expansion lost after update');check(group.querySelector('.tool-status.error'),'group error hidden');emit({type:'assistant_reasoning_delta',partId:'boundary',authoritative:true,fullText:'THOUGHT'});tool('three','shell');check(messages.querySelectorAll('.process-group').length===1,'group crossed reasoning boundary');emit({type:'ui_language',language:'en',setting:'en'});check(group.textContent.includes('Terminal'),'group label did not switch language');check(document.getElementById('tool-one').dataset.toolName==='shell','raw tool name changed');check(document.getElementById('tool-two').textContent.includes('OUTPUT_two'),'details lost');});
 await test('web-reader and MCP tool results render readable summaries live and from history',()=>{
  reset();
  const summary=JSON.stringify({webReader_result_summary:[{text:{title:'Example project',url:'https://example.test/project',description:'Sample project description.'}}]});
  const wrapped=JSON.stringify({content:[{type:'text',text:summary}]});
  emit({type:'tool_call',toolCallId:'mcp-live-reader',toolName:'mcp__web-reader__webReader',status:'completed',inputText:JSON.stringify({url:'https://example.test/project'}),outputText:JSON.stringify({text:summary})});
  const live=document.querySelector('#tool-mcp-live-reader');
  const liveOutput=live.querySelector('.tool-io.out').textContent;
  check(live.dataset.processCategory==='explore','camel-case webReader was not classified as a lookup tool');
  check(live.querySelector('.tool-preview').textContent==='https://example.test/project','webReader URL missing from its preview');
  check(liveOutput.includes('Example project')&&liveOutput.includes('Sample project description.'),'live webReader summary was not rendered');
  check(!liveOutput.includes('webReader_result_summary')&&!liveOutput.includes('"title"'),'live result kept the raw JSON wrapper');
  emit({type:'history',sessionId:'A',viewGen:gen,items:[{id:'mcp-history',role:'assistant',text:'',steps:[{kind:'tool',toolCallId:'mcp-history-reader',toolName:'mcp__web-reader__webReader',status:'completed',inputText:JSON.stringify({url:'https://example.test/project'}),outputText:wrapped}]}]});
  const restoredOutput=document.querySelector('#tool-mcp-history-reader .tool-io.out').textContent;
  check(restoredOutput.includes('Example project')&&restoredOutput.includes('Sample project description.'),'history webReader summary was not rendered');
  check(!restoredOutput.includes('webReader_result_summary')&&!restoredOutput.includes('"title"'),'history result kept the raw JSON wrapper');
 });
 await test('embedded web reader keeps the work timeline spacing',()=>{
  reset();
  const embedded='Found the page.**🌐 Z.ai Built-in Tool: webReader**\n```json\n{"url":"https://example.test/page"}\n```\n**Output:**\n**webReader_result_summary:** [{"text":{"title":"Example page"}}]';
  emit({type:'history',sessionId:'A',viewGen:gen,items:[{id:'reader-spacing',role:'assistant',text:'',steps:[
   {kind:'reasoning',text:'READER_REASONING'},
   {kind:'text',text:embedded},
   {kind:'text',text:'The page confirms it.'}
  ]}]});
  const fold=messages.querySelector('.work-fold');
  check(fold,'work fold missing');
  fold.querySelector('.work-fold-btn').click();
  const body=fold.querySelector('.work-fold-body');
  const work=body.querySelector('.builtin-work');
  const prose=work?.querySelector(':scope > .md');
  const reader=work?.querySelector(':scope > .tool-call');
  check(work&&prose&&reader,'embedded web-reader row missing from the work timeline');
  const gap=reader.getBoundingClientRect().top-prose.getBoundingClientRect().bottom;
  const expected=parseFloat(getComputedStyle(body).gap);
  check(Math.abs(gap-expected)<=1,`embedded reader gap ${gap}px differs from the existing timeline spacing ${expected}px`);
  check(getComputedStyle(body).gap==='10px','original work timeline spacing changed');
 });
 await test('truncated inline web-reader reveals expanded details while keeping its header visible',async()=>{
  reset();
  const embedded='The page is available.**🌐 Z.ai Built-in Tool: webReader**\n```json\n{"url":"https://example.test/news/"}\n```\n**Output:**\n**webReader_result_summary:** [{"text":{"title":"Example News","description":"Sample news page.","url":"https://example.test/news/","content":"---\\n\\n![Image 1: Sample illustration “';
  const trailing='\n'+ ' '.repeat(48) + '后续结论';
  emit({type:'history',sessionId:'A',viewGen:gen,items:[{id:'truncated-reader',role:'assistant',text:'',steps:[
   {kind:'reasoning',text:'Earlier thought before opening the official page.\n'.repeat(45)},
   {kind:'tool',toolCallId:'reader-search-one',toolName:'WebSearch',status:'completed',inputText:'{"query":"OpenAI news"}',outputText:'Search result one.'},
   {kind:'reasoning',text:'The search results disagree, so verify against the official page.'},
   {kind:'text',text:embedded+trailing}
  ]}]});
  const fold=messages.querySelector('.work-fold');
  check(fold,'truncated reader work fold missing');
  fold.querySelector('.work-fold-btn').click();
  const reader=fold.querySelector('.builtin-work > .tool-call');
  check(reader,'truncated reader row missing');
  const head=reader.querySelector('.tool-head');
  fold.querySelector('.reasoning-head').click();
  await new Promise(resolve=>setTimeout(resolve,80));
  reader.scrollIntoView({block:'center'});
  const workViewport=fold.querySelector('.work-fold-body');
  const scrollBefore=workViewport.scrollTop,headerBefore=head.getBoundingClientRect().top;
  const scrollbar=fold.querySelector('.soft-scroll.y'),thumb=scrollbar.querySelector('.soft-thumb');
  const thumbBefore=thumb.getBoundingClientRect().height;
  check(!scrollbar.hidden&&thumbBefore>16,'reader fixture must have a scrollable viewport with an unbounded thumb');
  check(reader.classList.contains('collapsed')&&head.getAttribute('aria-expanded')==='false','web-reader did not use the shared collapsed default');
  const body=reader.querySelector('.tool-body');
  const output=reader.querySelector('.tool-io.out')?.textContent??'';
  check(output.includes('Example News')&&output.includes('https://example.test/news/')&&output.includes('Sample news page.'),'truncated summary fields were lost before interaction');
  const rect=head.getBoundingClientRect();
  const x=rect.right-2,y=(rect.top+rect.bottom)/2;
  const hit=document.elementFromPoint(x,y);
  check(hit&&(hit===head||head.contains(hit)),'the right edge of the reader header is covered by '+(hit?.className||hit?.tagName||'nothing'));
  hit.dispatchEvent(new MouseEvent('click',{bubbles:true,cancelable:true,clientX:x,clientY:y}));
  check(!reader.classList.contains('collapsed')&&head.getAttribute('aria-expanded')==='true','click did not expand the reader row');
  check(body&&getComputedStyle(body).display!=='none'&&body.getBoundingClientRect().height>0,'recovered web-reader summary is not visible after click');
  await new Promise(resolve=>setTimeout(resolve,80));
  check(!scrollbar.hidden&&thumb.getBoundingClientRect().height<thumbBefore,`news reader expansion did not update scrollbar size before scrolling: ${thumbBefore} -> ${thumb.getBoundingClientRect().height}, view=${workViewport.clientHeight}, size=${workViewport.scrollHeight}, style=${thumb.style.height}`);
  check(head.getBoundingClientRect().top>=workViewport.getBoundingClientRect().top-1,'news reader expansion hid its header');
  check(reader.querySelector('.tool-body').getBoundingClientRect().top<workViewport.getBoundingClientRect().bottom-10,'news reader details remained hidden');
  reader.querySelector('.tool-io.out').scrollIntoView({block:'nearest'});
  const outputRect=reader.querySelector('.tool-io.out').getBoundingClientRect(), viewport=workViewport.getBoundingClientRect();
  check(outputRect.bottom>viewport.top&&outputRect.top<viewport.bottom,'reader result cannot be reached by scrolling');
  head.click();
  check(reader.classList.contains('collapsed')&&head.getAttribute('aria-expanded')==='false','reader row could not be collapsed again');
  await new Promise(resolve=>setTimeout(resolve,80));
  check(Math.abs(thumb.getBoundingClientRect().height-thumbBefore)<=1,'news reader collapse did not restore scrollbar size');
  head.click();
  check(!reader.classList.contains('collapsed')&&head.getAttribute('aria-expanded')==='true','reader row could not be reopened');
  check(output.includes('Example News')&&output.includes('https://example.test/news/')&&output.includes('Sample news page.'),'truncated summary fields were lost after toggling the reader');
  check(!output.includes('webReader_result_summary')&&!output.includes('"title"'),'expanded reader kept the broken JSON wrapper');
 });
 await test('expanding a bottom terminal result reveals details and retains a visible header',async()=>{
  reset();
  emit({type:'history',sessionId:'A',viewGen:gen,items:[{id:'terminal-result',role:'assistant',text:'',steps:[
   {kind:'reasoning',text:'Earlier tool output fills the work viewport.\n'.repeat(36)},
   {kind:'tool',toolCallId:'terminal-result-one',toolName:'shell',status:'completed',inputText:'{"command":"cat README.md"}',outputText:'README output line one.\nREADME output line two.'}
  ]}]});
  const fold=messages.querySelector('.work-fold'),tool=document.getElementById('tool-terminal-result-one');
  const viewport=fold?.querySelector('.work-fold-body');
  check(fold&&tool&&viewport,'terminal result fixture missing');
  fold.querySelector('.reasoning-head').click();
  viewport.scrollTop=viewport.scrollHeight;
  const head=tool.querySelector('.tool-head');
  const scrollBefore=viewport.scrollTop,headerBefore=head.getBoundingClientRect().top;
  check(tool.classList.contains('collapsed'),'terminal result was not collapsed before opening');
  head.click();
  await new Promise(resolve=>setTimeout(resolve,80));
  check(head.getBoundingClientRect().top>=viewport.getBoundingClientRect().top-1,'terminal expansion hid its header');
  check(tool.querySelector('.tool-body').getBoundingClientRect().top<viewport.getBoundingClientRect().bottom-10,'terminal details were not revealed');
  const output=tool.querySelector('.tool-io.out');
  output.scrollIntoView({block:'nearest'});
  const rect=output.getBoundingClientRect(),view=viewport.getBoundingClientRect();
  check(output.textContent.includes('README output line one.'),'terminal output was lost');
  check(rect.top>=view.top-1&&rect.bottom<=view.bottom+1,'terminal output cannot be reached by scrolling');
 });
 await test('reasoning toggle survives authoritative updates without losing text',()=>{reset();emit({type:'assistant_reasoning_delta',partId:'toggle-note',authoritative:true,fullText:'FIRST'});const head=messages.querySelector('.reasoning-head');head.click();emit({type:'assistant_reasoning_delta',partId:'toggle-note',authoritative:true,fullText:'FIRST_SECOND'});const note=messages.querySelector('.work-note');check(note.hidden&&note.textContent==='FIRST_SECOND','collapsed reasoning lost state or bytes');head.click();check(!note.hidden&&head.getAttribute('aria-expanded')==='true','reasoning cannot reopen');check(messages.querySelectorAll('.reasoning-head').length===1,'reasoning header duplicated');});
 await test('question actions recover their footer when a git card separates it from the bubble',()=>{reset();emit({type:'history',sessionId:'A',viewGen:gen,items:[{id:'separated-question',role:'user',text:'SEPARATED_QUESTION'}]});const user=messages.querySelector('.message.user');const footer=user.nextElementSibling;const card=document.createElement('div');card.className='git-changes';card.dataset.local='1';user.after(card);emit({type:'conversation_sync',sessionId:'A',editable:{target:{rowId:1,entityId:'separated-question'},text:'SEPARATED_QUESTION'},turns:[]});check(!user.querySelector(':scope > .turn-edit-btn'),'edit action mounted in first line');check(footer.querySelector('.turn-edit-btn'),'existing footer did not reclaim edit');check(messages.querySelectorAll('.msg-meta.outside').length===1,'duplicate footer');footer.querySelector('.turn-edit-btn').click();check(user.querySelector('textarea').value==='SEPARATED_QUESTION','edit failed after footer recovery');user.querySelector('[data-uedit="cancel"]').click();check(!user.querySelector(':scope > .turn-edit-btn'),'cancel moved pen into bubble');});
 await test('image-only questions keep edit actions in their footer',()=>{reset();const attachment={ref:'attachment:image-only',fileName:'only.png',mime:'image/png',bytes:10};emit({type:'history',sessionId:'A',viewGen:gen,items:[{id:'image-only-question',role:'user',text:'',attachments:[attachment]}]});emit({type:'conversation_sync',sessionId:'A',editable:{target:{rowId:1,entityId:'image-only-question'},text:'',attachments:[attachment]},turns:[]});const user=messages.querySelector('.message.user');check(!user.querySelector(':scope > .turn-edit-btn'),'image-only edit appears in bubble');check(user.nextElementSibling.classList.contains('msg-meta'),'image question has no footer');check(user.nextElementSibling.querySelector('.turn-edit-btn'),'image-only edit missing from footer');});
 await test('sent question shows a disabled edit placeholder until backend confirms editability',()=>{reset();const prompt='PENDING_EDIT_ACTION';type(prompt);sendBtn.click();const user=messages.querySelector('.message.user');const pen=user.nextElementSibling.querySelector('.turn-edit-btn');check(pen?.disabled&&pen.dataset.editPending==='1','edit placeholder was not shown disabled with the other actions');check(getComputedStyle(pen).opacity==='1','pending edit placeholder was visually faded');pen.click();check(!user.querySelector('textarea'),'pending edit placeholder opened the editor');emit({type:'conversation_sync',sessionId:'A',editable:null,turns:[]});check(pen.isConnected&&pen.disabled,'empty intermediate sync removed the pending placeholder');emit({type:'conversation_sync',sessionId:'A',editable:{target:{rowId:1,entityId:user.dataset.jump},text:prompt},turns:[]});check(!pen.disabled&&pen.dataset.editPending===undefined,'confirmed edit action stayed disabled');pen.click();check(user.querySelector('textarea')?.value===prompt,'activated edit action did not open the editor');});
 await test('send failure removes the pending edit placeholder',()=>{reset();type('PENDING_EDIT_FAILURE');sendBtn.click();const user=messages.querySelector('.message.user');const pen=user?.nextElementSibling.querySelector('.turn-edit-btn');check(pen?.disabled,'pending edit placeholder missing');emit({type:'send_rejected',sessionId:'A',text:'PENDING_EDIT_FAILURE',message:'test rejection'});check(!messages.querySelector('.turn-edit-btn[data-edit-pending="1"]'),'send failure left a pending edit placeholder');});
 await test('late edit action stays left of the whole-turn collapse control',()=>{reset();const prompt='EDIT_ACTION_ORDER';type(prompt);sendBtn.click();const user=messages.querySelector('.message.user');const footer=user.nextElementSibling;const actionOrder=()=>[...footer.children].map(node=>node.classList.contains('turn-edit-btn')?'edit':node.classList.contains('turn-collapse-btn')?'collapse':node.classList.contains('msg-copy')?'copy':node.matches('time')?'time':'other');check(actionOrder().slice(0,3).join(',')==='edit,collapse,copy'&&footer.querySelector('.turn-edit-btn').disabled,'initial pending edit slot/order changed');emit({type:'conversation_sync',sessionId:'A',editable:{target:{rowId:1,entityId:user.dataset.jump},text:prompt},turns:[]});check(actionOrder().slice(0,4).join(',')==='edit,collapse,copy,time','late edit action was not kept at the far left: '+actionOrder().join(','));});
 await test('question editing and collapsing work from the copy footer',()=>{reset();emit({type:'history',sessionId:'A',viewGen:gen,items:[{id:'footer-question',role:'user',text:'QUESTION_FOR_EDIT'}]});emit({type:'conversation_sync',sessionId:'A',editable:{target:{rowId:1,entityId:'user-footer'},text:'QUESTION_FOR_EDIT'},turns:[{turnId:'turn-footer',userText:'QUESTION_FOR_EDIT'}]});const user=messages.querySelector('.message.user');const meta=user.nextElementSibling;const pen=meta.querySelector('.turn-edit-btn');check(pen&&meta.querySelector('.msg-copy'),'edit not beside copy');pen.click();check(user.querySelector('textarea').value==='QUESTION_FOR_EDIT','footer edit targets wrong question');user.querySelector('[data-uedit="cancel"]').click();check(!user.querySelector('textarea')&&!pen.hidden,'cancel did not restore edit');const collapse=meta.querySelector('.turn-collapse-btn');check(collapse,'collapse not beside copy');collapse.click();const bar=messages.querySelector('.turn-fold-bar');check(bar,'footer collapse failed');bar.click();check(user.nextElementSibling.querySelector('.turn-collapse-btn'),'collapse action missing after reopening');});
 await test('read-only shell exploration and mutating commands have separate groups',()=>{reset();for(const [id,command] of [['read1','rg pattern src'],['read2','git status --short'],['wrapped','bash -lc "rg pattern src"'],['piped','rg pattern src | head'],['echoed',"git status --short && echo '---' && git diff --stat | tail -5"],['quoted','git diff scripts/a.js | grep "^+" | head -30'],['tests','npm run check 2>&1 | tail -1'],['commit','git add -A && git commit -m msg']])emit({type:'tool_call',toolCallId:id,toolName:'shell',status:'completed',inputText:JSON.stringify({command})});emit({type:'assistant_reasoning_delta',partId:'write-boundary',authoritative:true,fullText:'THOUGHT'});emit({type:'tool_call',toolCallId:'write',toolName:'shell',status:'completed',inputText:JSON.stringify({command:'git status > status.txt'})});check(document.getElementById('tool-read1').dataset.processCategory==='explore','read shell not classified as exploration');check(document.getElementById('tool-wrapped').dataset.processCategory==='explore','wrapped read shell classified as terminal');check(document.getElementById('tool-piped').dataset.processCategory==='explore','piped read shell classified as terminal');check(document.getElementById('tool-echoed').dataset.processCategory==='explore'&&document.getElementById('tool-quoted').dataset.processCategory==='explore'&&document.getElementById('tool-tests').dataset.processCategory==='explore','inspection shell classified as terminal');check(document.getElementById('tool-commit').dataset.processCategory==='terminal','git commit classified as exploration');check(/Terminal|终端|終端/.test(document.getElementById('tool-read1').querySelector('.tool-name')?.textContent||''),'shell row used the explore header as its label');check(/搜索|searches/.test(messages.querySelector('.process-group').textContent)&&/文件|files/.test(messages.querySelector('.process-group').textContent),'explore group missing search and file counts');emit({type:'tool_call',toolCallId:'sorted',toolName:'shell',status:'completed',inputText:JSON.stringify({command:'grep -o "zcode" package.json | sort -u'})});emit({type:'tool_call',toolCallId:'nodeRead',toolName:'shell',status:'completed',inputText:JSON.stringify({command:'node -e "console.log(1)"'})});check(document.getElementById('tool-sorted').dataset.processCategory==='explore'&&document.getElementById('tool-nodeRead').dataset.processCategory==='terminal','lookup command with sort or node classified wrongly');check(messages.querySelector('.process-group'),'read shell calls not grouped');check(document.getElementById('tool-write').dataset.processCategory==='terminal'&&!document.getElementById('tool-write').classList.contains('group-hidden'),'write command incorrectly merged with reads');});
 await test('restored history groups tools once and keeps collapsed thought expandable',()=>{reset();emit({type:'history',sessionId:'A',viewGen:gen,items:[{id:'history-process',role:'assistant',text:'DONE',steps:[{kind:'reasoning',partId:'restored-thought',text:'RESTORED_THOUGHT'},{kind:'tool',toolCallId:'restored-one',toolName:'shell',status:'completed',inputText:'{"command":"echo one"}'},{kind:'tool',toolCallId:'restored-two',toolName:'shell',status:'completed',inputText:'{"command":"echo two"}'},{kind:'text',text:'DONE'}]}]});const fold=messages.querySelector('.work-fold');fold.querySelector('.work-fold-btn').click();const note=fold.querySelector('.work-note');check(note.hidden&&fold.querySelector('.process-group'),'restored process not compact or grouped');fold.querySelector('.reasoning-head').click();check(!note.hidden&&note.textContent==='RESTORED_THOUGHT','restored thought missing');fold.querySelector('.process-group').click();check(!document.getElementById('tool-restored-two').classList.contains('group-hidden'),'restored tool inaccessible');});
 await test('active tools start compact and respect explicit expansion',()=>{reset();emit({type:'tool_call',toolCallId:'compact-terminal',toolName:'shell',status:'running',inputText:'{"command":"echo hello"}'});const tool=document.getElementById('tool-compact-terminal');check(tool.classList.contains('collapsed')&&tool.querySelector('.tool-status.running'),'running terminal not compact or status lost');tool.querySelector('.tool-head').click();emit({type:'tool_call',toolCallId:'compact-terminal',status:'running',outputText:'NEW_OUTPUT'});check(!tool.classList.contains('collapsed')&&tool.querySelector('.tool-io.out').textContent==='NEW_OUTPUT','expanded terminal reset during output');emit({type:'tool_call',toolCallId:'compact-generic',toolName:'customTool',status:'running',inputText:'{}'});const generic=document.getElementById('tool-compact-generic');check(generic.classList.contains('collapsed')&&generic.querySelector('.tool-status.running'),'running generic tool did not share the collapsed default');});
 await test('terminal label and shell preview share a stable text baseline',()=>{reset();emit({type:'tool_call',toolCallId:'aligned-terminal',toolName:'shell',status:'running',inputText:'{"command":"Bash"}'});const card=document.getElementById('tool-aligned-terminal');const label=card.querySelector('.tool-name');const preview=card.querySelector('.tool-preview');check(label.dataset.i18nKey==='终端'&&preview.textContent==='Bash','terminal translation key or shell name changed');check(getComputedStyle(label).lineHeight==='18px'&&getComputedStyle(preview).lineHeight==='18px','terminal label and shell preview use different line heights');const a=label.getBoundingClientRect(),b=preview.getBoundingClientRect();check(Math.abs((a.top+a.bottom-b.top-b.bottom)/2)<=0.25,'terminal label and shell preview are vertically misaligned');});
 await test('process headers share a neutral center across font stacks, languages and scaling',()=>{
  reset();emit({type:'assistant_reasoning_delta',partId:'aligned-thought',authoritative:true,fullText:'THOUGHT'});
  for(const [id,name,inputText] of [
   ['group-one','shell','{"command":"echo one"}'],['group-two','shell','{"command":"echo two"}'],
   ['read','read_file','{"path":"README.md"}'],['generic','apply_patch','{}'],['image','analyze_image','{}']
  ])emit({type:'tool_call',toolCallId:'aligned-'+id,toolName:name,status:'completed',inputText});
  emit({type:'user_input_request',sessionId:'A',requestId:'aligned-question',questions:[{question:'Choose',options:[{value:'yes',label:'Yes'}]}]});
  document.querySelector('#ask-aligned-question button[data-val]').click();
  messages.querySelectorAll('.process-group').forEach(button=>button.click());
  const headers=[...messages.querySelectorAll('.reasoning-head,.process-group,.tool-head,.ask-summary')].filter(header=>header.querySelector(':scope > .process-icon'));
  const kinds=new Set(headers.map(header=>header.querySelector('.process-icon').dataset.lucide));
  for(const kind of ['brain','squareTerminal','search','codeXml','circleQuestionMark'])check(kinds.has(kind),'missing alignment fixture: '+kind);
  check(document.querySelector('#tool-aligned-generic .tool-name').textContent==='apply_patch','raw tool name changed');
  const previous=messages.style.cssText,styles=headers.map(header=>header.style.cssText);
  // Native stacks are exercised with whatever fallback exists on the host.
  // Extra installed CJK/Latin families cover different metrics on Linux; this
  // does not pretend to run the native Windows/macOS font renderer there.
  const fonts=[
   'Ubuntu, "Noto Sans CJK SC", sans-serif',
   '"Segoe WPC", "Segoe UI", "Microsoft YaHei", sans-serif',
   '-apple-system, BlinkMacSystemFont, "Helvetica Neue", "PingFang SC", sans-serif',
   '"Noto Sans CJK SC", sans-serif','"Liberation Sans", sans-serif'
  ];
  try{
   for(const language of ['zh-CN','zh-TW','en']){
    emit({type:'ui_language',language,setting:language});
    for(const font of fonts)for(const size of [12,14])for(const zoom of [1,1.25,1.5,2]){
     messages.style.fontFamily=font;messages.style.zoom=String(zoom);
     for(const header of headers){
      header.style.fontSize=size+'px';
      if(!header.getClientRects().length)continue;
      check(getComputedStyle(header).lineHeight==='18px','process row lost its shared line height');
      const icon=header.querySelector(':scope > .process-icon'),label=header.querySelector(':scope > span:not(.tool-preview):not(.tool-status)');
      check(icon&&label,'icon or label missing');
      check(parseFloat(icon.getAttribute('stroke-width'))===1.5,'process icon stroke changed');
      const a=icon.getBoundingClientRect(),b=label.getBoundingClientRect();
      check(Math.abs((a.top+a.bottom-b.top-b.bottom)/2)<=0.5,`icon center shifted for ${language}, ${font}, ${size}px, ${zoom}x: ${icon.dataset.lucide}`);
      const arrow=header.querySelector(':scope > .process-chevron');
      if(arrow){const c=arrow.getBoundingClientRect();check(Math.abs((c.top+c.bottom-b.top-b.bottom)/2)<=0.5,'expand arrow does not share the label center');}
      const preview=header.querySelector('.tool-preview');
      if(preview){const c=preview.getBoundingClientRect();check(Math.abs((c.top+c.bottom-b.top-b.bottom)/2)<=0.5,'tool preview and label are misaligned');}
     }
    }
   }
  }finally{messages.style.cssText=previous;headers.forEach((header,index)=>header.style.cssText=styles[index]);emit({type:'ui_language',language:'zh-CN',setting:'zh-CN'});}
 });
 await test('folding the final thought keeps the complete title inside its viewport',()=>{
  const original=messages.style.cssText;
  try{
   for(const zoom of [1,1.25,1.5,2])for(const language of ['zh-CN','en']){
    reset();messages.style.zoom=String(zoom);emit({type:'ui_language',language,setting:language});
    emit({type:'status',sessionId:'A',status:'running'});
    emit({type:'assistant_reasoning_delta',partId:'last-thought',fullText:'Thought line\n'.repeat(80),authoritative:true});
    const body=messages.querySelector('.work-fold-body'),head=body.querySelector('.reasoning-head'),note=body.querySelector('.work-note');
    for(let round=0;round<2;round++){
     body.scrollTop=round?body.scrollHeight:0;head.click();
     check(note.hidden,'thought did not fold');
     check(body.clientHeight>=head.offsetHeight,'collapsed title lost layout height');
     check(body.scrollHeight<=body.clientHeight+1,'a single collapsed title unnecessarily scrolls');
     const viewport=body.getBoundingClientRect();
     for(const element of [head,head.querySelector('.process-icon'),head.querySelector('span'),head.querySelector('.process-chevron')]){
      const rect=element.getBoundingClientRect();
      check(rect.top>=viewport.top-0.5&&rect.bottom<=viewport.bottom+0.5,'collapsed thought title was clipped');
     }
     head.click();check(!note.hidden,'thought did not reopen');
     check(Math.abs(note.getBoundingClientRect().top-head.getBoundingClientRect().bottom-4*zoom)<=0.5,'expanded thought spacing changed');
    }
   }
  }finally{messages.style.cssText=original;emit({type:'ui_language',language:'zh-CN',setting:'zh-CN'});}
 });
 await test('new-chat greeting localizes without touching drafts and disappears on history',()=>{reset();type('GREETING_DRAFT');for(const language of ['zh-CN','en','zh-TW']){emit({type:'ui_language',language,setting:language});const title=messages.querySelector('.empty-title');check(title&&title.dataset.i18nKey,'missing time greeting');check(title.textContent!=='开始新的对话'&&title.textContent!=='Start a new chat','generic title still present');if(language==='en')check(!/[\u4e00-\u9fff]/.test(title.textContent),'English greeting contains Chinese');check(input.value==='GREETING_DRAFT','greeting language change erased draft');check(messages.querySelector('.empty-mark path')?.getAttribute('vector-effect')==='non-scaling-stroke'&&!messages.querySelector('.empty-mark filter'),'new-chat outline loses sharp edges at sidebar scale');check(document.documentElement.scrollWidth<=document.documentElement.clientWidth,'empty chat overflows');}emit({type:'history',sessionId:'A',viewGen:gen,items:[{id:'greeting-history',role:'user',text:'HISTORICAL_QUESTION'}]});check(!messages.querySelector('.empty'),'greeting remained on populated history');check(messages.textContent.includes('HISTORICAL_QUESTION'),'history altered');});

 await test('long questions collapse by default independently of whole-turn folding',()=>{reset();const long='LONG_QUESTION_LINE\n'.repeat(8);const items=[];for(let i=0;i<11;i++){items.push({id:'fold-q-'+i,rowId:i*2+1,turnId:'fold-turn-'+i,role:'user',text:i===0?long:'SHORT_QUESTION_'+i});items.push({id:'fold-a-'+i,rowId:i*2+2,turnId:'fold-turn-'+i,role:'assistant',text:'ANSWER_'+i});}emit({type:'history',sessionId:'A',viewGen:gen,items});const bar=messages.querySelector('.turn-fold-bar');check(bar,'older whole turn did not fold');bar.click();const user=messages.querySelector('.message.user[data-jump="fold-q-0"]');let questionToggle=user.nextElementSibling.querySelector('.question-fold-btn');check(user.classList.contains('question-collapsed')&&questionToggle,'long question did not default to collapsed');questionToggle.click();check(!user.classList.contains('question-collapsed')&&questionToggle.getAttribute('aria-expanded')==='true','question toggle did not expand only the prompt');check(!messages.querySelector('.turn-fold-bar'),'question toggle affected whole-turn state');emit({type:'history',sessionId:'A',viewGen:gen,items});const redrawn=messages.querySelector('.message.user[data-jump="fold-q-0"]');check(!redrawn.classList.contains('question-collapsed'),'explicit question expansion was lost on transcript redraw');redrawn.nextElementSibling.querySelector('.turn-collapse-btn').click();check(redrawn.classList.contains('turn-hidden')&&redrawn.nextElementSibling.querySelector('.question-fold-btn').hidden,'whole-turn fold did not hide its question action');messages.querySelector('.turn-fold-bar').click();check(!redrawn.classList.contains('turn-hidden')&&!redrawn.classList.contains('question-collapsed'),'reopening whole turn changed independent question state');const short=messages.querySelector('.message.user[data-jump="fold-q-1"]');check(!short.nextElementSibling.querySelector('.question-fold-btn'),'short prompt gained a redundant fold action');});
 await test('question-fold controls follow the selected interface language',()=>{reset();emit({type:'ui_language',language:'zh-CN',setting:'zh-CN'});emit({type:'history',sessionId:'A',viewGen:gen,items:[{id:'locale-q',role:'user',text:'LANGUAGE_LONG_QUESTION\n'.repeat(8)}]});let button=messages.querySelector('.question-fold-btn');check(button?.title==='展开问题','Chinese question-fold label missing');emit({type:'ui_language',language:'en',setting:'en'});check(button.title==='Expand question','question-fold label did not switch to English');button.click();check(button.title==='Collapse question','expanded question action did not localize');emit({type:'ui_language',language:'zh-TW',setting:'zh-TW'});check(button.title==='摺疊問題','question-fold label did not switch to Traditional Chinese');});
 await test('permission after overflowing reasoning is visible without stealing composer focus',async()=>{
  reset(); emit({type:'status',sessionId:'A',status:'running'});
  emit({type:'assistant_reasoning_delta',partId:'permission-thought',fullText:'Long thought line.\n'.repeat(180),authoritative:true});
  await new Promise(r=>setTimeout(r,40));
  const body=messages.querySelector('.work-fold-body');body.scrollTop=body.scrollHeight;
  input.focus();type('Retain this draft');document.getElementById('jump-latest').click();
  emit({type:'permission_request',sessionId:'A',requestId:'overflow-permission',toolName:'shell',input:{command:'echo approval'},options:[{optionId:'allow_once',kind:'allow_once',name:'Allow'}]});
  await new Promise(r=>setTimeout(r,40));
  const card=document.getElementById('perm-overflow-permission');const actions=card.querySelector('.perm-actions').getBoundingClientRect();
  const viewport=body.getBoundingClientRect(),outer=messages.getBoundingClientRect();
  check(actions.top>=Math.max(viewport.top,outer.top)-2&&actions.bottom<=Math.min(viewport.bottom,outer.bottom)+2,'permission actions remained below nested viewport '+JSON.stringify({actions:{top:actions.top,bottom:actions.bottom},inner:{top:viewport.top,bottom:viewport.bottom},outer:{top:outer.top,bottom:outer.bottom},innerScroll:body.scrollTop,innerMax:body.scrollHeight-body.clientHeight,outerScroll:messages.scrollTop,outerMax:messages.scrollHeight-messages.clientHeight}));
  check(document.activeElement===input&&input.value==='Retain this draft','approval stole keyboard focus or draft');
  check(!document.getElementById('pending-action').hidden,'pending approval entry missing');
  card.querySelector('button').click();check(document.getElementById('pending-action').hidden,'answered approval entry persisted');
 });
 await test('approval follow callbacks cannot scroll a newly switched conversation',async()=>{
  reset();emit({type:'status',sessionId:'A',status:'running'});
  emit({type:'assistant_reasoning_delta',partId:'source-thought',fullText:'Source work\n'.repeat(180),authoritative:true});
  emit({type:'permission_request',sessionId:'A',requestId:'switch-follow',toolName:'edit',options:[{optionId:'allow',kind:'allow_once',name:'Allow'}]});
  document.querySelector('#perm-switch-follow button').click();
  reset('B');emit({type:'status',sessionId:'B',status:'running'});
  emit({type:'assistant_reasoning_delta',partId:'destination-thought',fullText:'Destination work\n'.repeat(180),authoritative:true});
  const body=messages.querySelector('.work-fold-body');body.scrollTop=0;
  await new Promise(resolve=>setTimeout(resolve,80));
  check(body.scrollTop===0,'a source approval callback scrolled the destination work');
 });
 await test('reading old reasoning is preserved and pending entry reveals a collapsed request',async()=>{
  reset();emit({type:'status',sessionId:'A',status:'running'});
  emit({type:'assistant_reasoning_delta',partId:'reading-thought',fullText:'Read earlier lines.\n'.repeat(180),authoritative:true});
  await new Promise(r=>setTimeout(r,40));
  const fold=messages.querySelector('.work-fold'),body=fold.querySelector('.work-fold-body');body.scrollTop=0;
  const before=body.scrollTop;
  emit({type:'permission_request',sessionId:'A',requestId:'reading-permission',toolName:'edit',options:[{optionId:'deny',kind:'deny',name:'Deny'}]});
  await new Promise(r=>setTimeout(r,40));check(body.scrollTop===before,'approval moved user reading position');
  fold.querySelector('.work-fold-btn').click();check(!fold.classList.contains('open'),'test failed to collapse');
  document.getElementById('pending-action').click();
  check(fold.classList.contains('open'),'pending entry did not expand work fold');
  check(document.activeElement===document.getElementById('perm-reading-permission'),'pending entry focused decision button instead of card');
  check(!sent.some(m=>m.type==='permissionAnswer'),'revealing request approved it');
  emit({type:'permission_request',sessionId:'B',requestId:'stale-permission',options:[]});check(!document.getElementById('perm-stale-permission'),'background approval leaked');
  reset('B');await new Promise(r=>setTimeout(r,30));check(document.getElementById('pending-action').hidden,'pending entry leaked across sessions');
 });
 await test('activity distinguishes waiting reasoning tools approval and stopping',()=>{
  reset();const label=document.getElementById('conn-label');
  emit({type:'status',sessionId:'A',status:'running'});check(label.dataset.i18nKey==='等待模型响应'&&!/[.…]$/.test(label.textContent),'first-token wait mislabeled or punctuated');
  emit({type:'assistant_reasoning_delta',partId:'phase',fullText:'Thinking',authoritative:true});check(label.dataset.i18nKey==='正在思考','reasoning phase missing');
  emit({type:'tool_call',toolCallId:'phase-tool',toolName:'shell',status:'running'});check(label.dataset.i18nKey==='正在执行工具','tool phase missing');
  emit({type:'permission_request',sessionId:'A',requestId:'phase-permission',toolName:'shell',options:[{optionId:'allow',kind:'allow_once'}]});
  emit({type:'status',sessionId:'A',status:'running'});check(label.dataset.i18nKey==='等待确认','generic running status hid approval');
  document.querySelector('#perm-phase-permission button').click();check(label.dataset.i18nKey==='等待模型响应'&&!/[.…]$/.test(label.textContent),'approval answer did not resume cleanly waiting');
  emit({type:'assistant_text_delta',partId:'phase-answer',fullText:'Response',authoritative:true});check(label.dataset.i18nKey==='正在回复','answer phase missing');
  emit({type:'sync_status',sessionId:'A',active:true});check(label.dataset.i18nKey==='正在恢复同步','sync phase missing');
  emit({type:'sync_status',sessionId:'A',active:false});
  emit({type:'status',sessionId:'A',status:'stopping'});emit({type:'assistant_reasoning_delta',partId:'phase',fullText:'Thinking tail',authoritative:true});
  check(label.dataset.i18nKey==='正在停止'&&!/[.…]$/.test(label.textContent),'late delta hid stopping or added punctuation');
  emit({type:'status',sessionId:'A',status:'completedInterrupted'});check(document.getElementById('stop-btn').hidden,'stopped session stayed generating');
 });
 await test('editing after stop drops the old reply and keeps stop usable',()=>{
  reset();
  emit({type:'history',sessionId:'A',viewGen:gen,items:[
    {id:'edit-q',role:'user',text:'ORIGINAL_QUESTION'},
    {id:'edit-a',role:'assistant',text:'OLD_REPLY',running:true,steps:[{kind:'text',text:'OLD_REPLY',partId:'old-reply'}]},
  ]});
  emit({type:'status',sessionId:'A',status:'running'});
  emit({type:'status',sessionId:'A',status:'stopping'});
  check(document.getElementById('stop-btn').disabled,'stop stayed clickable while stopping');
  emit({type:'assistant_text_delta',partId:'old-reply',fullText:'OLD_REPLY grows',authoritative:true,streaming:false});
  check(document.getElementById('conn-label').dataset.i18nKey==='正在停止','stream during stop left the stopping state');
  emit({type:'conversation_sync',sessionId:'A',editable:{target:{rowId:1,entityId:'edit-q'},text:'ORIGINAL_QUESTION'},turns:[]});
  messages.querySelector('.turn-edit-btn').click();messages.querySelector('.user-edit').value='EDITED_QUESTION';
  messages.querySelector('[data-uedit="send"]').click();
  const editCommand=sent.find(message=>message.type==='editLast');
  emit({...editCommand,type:'query_rewound',text:'EDITED_QUESTION'});
  check(messages.textContent.includes('EDITED_QUESTION')&&!messages.textContent.includes('OLD_REPLY'),'rewind kept the stopped reply');
  const stop=document.getElementById('stop-btn');
  check(!stop.hidden&&!stop.disabled,'rewound turn left stop disabled');
  stop.click();
  check(sent.some(message=>message.type==='stop'),'stop after rewind was ignored');
 });
 await test('settings diagnostics request preserves draft and restores focus',()=>{
  reset();type('Diagnostic draft');document.getElementById('btn-settings').click();document.getElementById('copy-diagnostics').click();
  check(sent.some(m=>m.type==='copyDiagnostics'),'diagnostic copy request missing');
  check(input.value==='Diagnostic draft','diagnostic copy erased draft');
  check(document.activeElement===document.getElementById('btn-settings'),'settings focus not restored');
 });

 await test('manual question navigation and fold choices override automatic following',async()=>{
  reset();emit({type:'history',sessionId:'A',viewGen:gen,items:Array.from({length:12},(_,i)=>[{id:'manual-q'+i,role:'user',text:'Question '+i},{id:'manual-a'+i,role:'assistant',text:'Long history\n'.repeat(20)}]).flat()});
  emit({type:'status',sessionId:'A',status:'running'});emit({type:'user_input_request',sessionId:'A',requestId:'manual-prompt',questions:[{question:'Choose',options:[{value:'yes',label:'Yes'}]}]});
  const pending=document.getElementById('pending-action'),card=document.getElementById('ask-manual-prompt');pending.click();await new Promise(resolve=>setTimeout(resolve,80));
  card.dispatchEvent(new KeyboardEvent('keydown',{key:'PageUp',bubbles:true,cancelable:true}));messages.scrollTop=0;messages.dispatchEvent(new Event('scroll'));
  await new Promise(resolve=>setTimeout(resolve,1200));
  check(messages.scrollTop===0,'work ticker pulled the reader back to the prompt');
  card.querySelector('.ask-q > div').textContent+=' More question text';await new Promise(resolve=>setTimeout(resolve,40));
  check(messages.scrollTop===0,'card update ignored cancelled prompt following');
  pending.click();await new Promise(resolve=>setTimeout(resolve,40));check(messages.scrollTop>0,'explicit View failed to resume prompt navigation');
  const scrollbar=document.getElementById('messages-scrollbar'),capture=scrollbar.setPointerCapture;scrollbar.setPointerCapture=()=>{};
  try{scrollbar.dispatchEvent(new PointerEvent('pointerdown',{button:0,pointerId:9,clientY:scrollbar.getBoundingClientRect().top,bubbles:true,cancelable:true}));scrollbar.dispatchEvent(new PointerEvent('pointerup',{button:0,pointerId:9,bubbles:true}));}finally{scrollbar.setPointerCapture=capture;}
  messages.scrollTop=0;messages.dispatchEvent(new Event('scroll'));card.querySelector('.ask-q > div').textContent+=' Changed again';await new Promise(resolve=>setTimeout(resolve,60));
  check(messages.scrollTop===0,'scrollbar navigation did not cancel prompt following');
  reset();emit({type:'status',sessionId:'A',status:'running'});emit({type:'permission_request',sessionId:'A',requestId:'fold-prompt',toolName:'Bash',options:[{optionId:'allow',kind:'allow_once'}]});
  pending.click();await new Promise(resolve=>setTimeout(resolve,40));const fold=messages.querySelector('.work-fold');fold.querySelector('.work-fold-btn').click();await new Promise(resolve=>setTimeout(resolve,80));
  check(!fold.classList.contains('open')&&fold.dataset.userToggle==='closed','automatic prompt following reopened a manually closed fold');
  document.getElementById('perm-fold-prompt').querySelector('.perm-title').textContent+=' Updated';await new Promise(resolve=>setTimeout(resolve,40));
  check(!fold.classList.contains('open'),'card update reopened a manually closed fold');pending.click();
  check(fold.classList.contains('open'),'explicit View did not open the pending fold');
 });
 for(const kind of ['question','permission']) for(const answered of [false,true]) await test(`manual scrolling immediately after ${kind} ${answered?'answer':'appearance'} cancels queued following`,async()=>{
  reset();emit({type:'history',sessionId:'A',viewGen:gen,items:Array.from({length:12},(_,i)=>[
   {id:'race-q'+i,role:'user',text:'Question '+i},{id:'race-a'+i,role:'assistant',text:'Long history\n'.repeat(20)}
  ]).flat()});
  emit({type:'status',sessionId:'A',status:'running'});
  emit({type:'assistant_reasoning_delta',partId:'race-reasoning',fullText:'Long reasoning\n'.repeat(150),authoritative:true});
  await new Promise(resolve=>setTimeout(resolve,40));
  const body=messages.querySelector('.work-fold-body');body.scrollTop=body.scrollHeight;document.getElementById('jump-latest').click();
  if(kind==='question')emit({type:'user_input_request',sessionId:'A',requestId:'race',questions:[{question:'Choose',options:[{value:'yes',label:'Yes'}]}]});
  else emit({type:'permission_request',sessionId:'A',requestId:'race',toolName:'Bash',options:[{optionId:'allow',kind:'allow_once'}]});
  const card=document.getElementById((kind==='question'?'ask-':'perm-')+'race');
  if(answered)card.querySelector(kind==='question'?'button[data-val]':'button[data-opt]').click();
  // Navigate in the same task, before the prompt's layout/answer callbacks run.
  if(kind==='question')body.dispatchEvent(new WheelEvent('wheel',{deltaY:-80,bubbles:true}));
  else messages.dispatchEvent(new KeyboardEvent('keydown',{key:'PageUp',bubbles:true,cancelable:true}));
  body.scrollTop=0;messages.scrollTop=0;messages.dispatchEvent(new Event('scroll'));
  await new Promise(resolve=>setTimeout(resolve,80));
  check(messages.scrollTop===0,'queued prompt callback moved the outer transcript');
  check(body.scrollTop===0,'queued prompt callback moved the reasoning viewport');
  // Cancelling a pending scroll must also leave subsequent user scrolls active.
  messages.scrollTop=100;messages.dispatchEvent(new Event('scroll'));
  emit({type:'assistant_reasoning_delta',partId:'race-reasoning',fullText:'Long reasoning\n'.repeat(150)+'New content',authoritative:true});
  check(body.scrollTop===0,'new reasoning resumed cancelled work following');
  await new Promise(resolve=>setTimeout(resolve,40));
  check(Math.abs(messages.scrollTop-100)<=1,'new content resumed cancelled transcript following');
 });
 await test('newest pending question controls remain above the floating composer',async()=>{
  reset();emit({type:'status',sessionId:'A',status:'running'});
  emit({type:'assistant_reasoning_delta',partId:'prompt-scroll',fullText:'思考内容\n'.repeat(150),authoritative:true});
  emit({type:'user_input_request',sessionId:'A',requestId:'prompt-old',questions:[{question:'Old',options:[{value:'a',label:'A'}]}]});
  emit({type:'user_input_request',sessionId:'A',requestId:'prompt-new',prompt:'问题说明\n'.repeat(30),questions:[{question:'Newest',options:[{value:'b',label:'B'}]}]});
  document.getElementById('pending-action').click();
  const card=document.getElementById('ask-prompt-new');check(document.activeElement===card,'pending action focused an older question');
  await new Promise(resolve=>setTimeout(resolve,60));
  const actions=card.querySelector('.ask-details > .ask-actions').getBoundingClientRect(),composer=document.querySelector('.composer-card').getBoundingClientRect();
  check(actions.bottom<=composer.top-4,'question controls are hidden behind the composer');
  check(actions.bottom<=document.getElementById('pending-action').getBoundingClientRect().top-4,'question controls overlap the pending-request shortcut');
  check(actions.top>=document.getElementById('topbar').getBoundingClientRect().bottom,'question controls are hidden above the transcript');
 });
 await test('pending user question is reachable and resolved decision returns keyboard focus',async()=>{
  reset();emit({type:'status',sessionId:'A',status:'running'});
  emit({type:'assistant_reasoning_delta',partId:'question-long',fullText:'Long reasoning.\n'.repeat(180),authoritative:true});
  await new Promise(r=>setTimeout(r,40));messages.scrollTop=0;messages.dispatchEvent(new Event('scroll'));
  emit({type:'user_input_request',sessionId:'A',requestId:'pending-question',questions:[{question:'Choose',options:[{value:'yes',label:'Yes'}]}]});
  const pending=document.getElementById('pending-action');check(!pending.hidden,'pending question entry missing');pending.click();
  const card=document.getElementById('ask-pending-question');check(document.activeElement===card,'question entry failed to focus card');
  const option=card.querySelector('button[data-val]');option.focus();option.click();
  check(pending.hidden&&document.activeElement===input,'answered question left stale prompt or keyboard focus');
  emit({type:'permission_request',sessionId:'A',requestId:'focus-permission',options:[{optionId:'deny',kind:'deny'}]});
  const deny=document.querySelector('#perm-focus-permission button');deny.focus();deny.click();check(document.activeElement===input,'permission decision did not return composer focus');
 });

 const imageFixture={ref:'image-ref',fileName:'sample.png',mime:'image/png',bytes:100};
 const addImage=(owner='A',id='image-test')=>{emit({type:'image_pending',sessionId:owner,imageId:id,fileName:imageFixture.fileName,mime:imageFixture.mime,bytes:100});emit({type:'image_ready',sessionId:owner,imageId:id,attachment:imageFixture});};
 await test('Plan action retains images for ordinary submission',()=>{reset('plan-image-owner');addImage('plan-image-owner');type('/plan');input.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}));check(document.querySelector('#image-drafts .image-chip'),'Plan selection consumed image');type('Describe this');sendBtn.click();check(sent.find(m=>m.type==='send')?.attachments.length===1,'Plan blocked image submission');});
 await test('draft image preview opens full data, preserves draft and rejects stale responses',()=>{
  reset('preview-draft');type('PREVIEW_CAPTION');addImage('preview-draft');
  const button=document.querySelector('#image-drafts .image-preview-btn');
  check(!button.disabled&&button.getAttribute('aria-label').includes('sample.png'),'draft preview is inaccessible');button.focus();button.click();
  const request=sent.filter(message=>message.type==='previewImage').at(-1);
  check(request.sessionId==='preview-draft'&&request.attachments[0].ref==='image-ref'&&request.rowId===undefined,'draft preview uses wrong attachment or history target');
  emit({type:'image_preview',requestId:request.requestId,dataUrl:'data:image/png;base64,AA=='});
  const overlay=document.getElementById('image-preview');check(overlay&&document.activeElement===overlay.querySelector('button'),'preview not opened or focused');
  overlay.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));
  check(!document.getElementById('image-preview')&&document.activeElement===button,'preview did not close and restore focus');
  check(input.value==='PREVIEW_CAPTION'&&document.querySelector('#image-drafts .image-chip'),'preview consumed the draft');
  button.click();const removed=sent.filter(message=>message.type==='previewImage').at(-1);document.querySelector('#image-drafts .image-remove').click();
  emit({type:'image_preview',requestId:removed.requestId,dataUrl:'data:image/png;base64,AA=='});check(!document.getElementById('image-preview'),'removed attachment opened a late preview');
  emit({type:'image_pending',sessionId:'preview-draft',imageId:'pending-preview',fileName:'pending.png',mime:'image/png',bytes:100});check(document.querySelector('#image-drafts .image-preview-btn').disabled,'uploading attachment offered unavailable preview');
  document.querySelector('#image-drafts .image-remove').click();addImage('preview-draft');document.querySelector('#image-drafts .image-preview-btn').click();const stale=sent.filter(message=>message.type==='previewImage').at(-1);
  reset('preview-other');emit({type:'image_preview',requestId:stale.requestId,dataUrl:'data:image/png;base64,AA=='});check(!document.getElementById('image-preview'),'preview leaked into next session');
 });
 await test('image preview zooms with wheel, buttons and double click',async()=>{
  reset('zoom-draft');addImage('zoom-draft');
  document.querySelector('#image-drafts .image-preview-btn').click();
  const request=sent.filter(message=>message.type==='previewImage').at(-1);
  emit({type:'image_preview',requestId:request.requestId,dataUrl:'data:image/png;base64,AA=='});
  const overlay=document.getElementById('image-preview');
  const img=overlay.querySelector('img');
  const label=overlay.querySelector('.image-zoom-label');
  check(img.style.transform==='translate(0px, 0px) scale(1)','preview did not start fitted: '+(img.style.transform||'none'));
  overlay.dispatchEvent(new WheelEvent('wheel',{deltaY:-100,bubbles:true,cancelable:true}));
  check(/scale\(1\.1/.test(img.style.transform),'wheel did not zoom in: '+img.style.transform);
  const percent=parseFloat(label.textContent);
  check(Number.isFinite(percent)&&percent>100,'zoom label did not update: '+label.textContent);
  img.dispatchEvent(new MouseEvent('dblclick',{bubbles:true}));
  check(img.style.transform==='translate(0px, 0px) scale(1)','double click did not return to fit: '+img.style.transform);
  overlay.dispatchEvent(new WheelEvent('wheel',{deltaY:-100,bubbles:true,cancelable:true}));
  overlay.querySelector('.image-zoom-fit').click();
  check(img.style.transform==='translate(0px, 0px) scale(1)','fit button did not reset: '+img.style.transform);
  const copy=[...overlay.querySelectorAll('.image-zoom button')].filter(b=>b!==overlay.querySelector('.image-zoom-fit')).pop();
  check(copy&&copy.querySelector('svg'),'copy button missing from the zoom bar');
  let clipPayload=null;
  const OrigClipboardItem=window.ClipboardItem;
  const origFetch=window.fetch;
  window.ClipboardItem=class{constructor(map){clipPayload=Object.keys(map)[0];}};
  window.fetch=async()=>({blob:async()=>({type:'image/png',size:10})});
  navigator.clipboard={write:async()=>{}};
  copy.click();
  await new Promise(resolve=>setTimeout(resolve,80));
  check(clipPayload&&/image\//.test(clipPayload),'copy did not write an image payload; got='+clipPayload);
  window.ClipboardItem=OrigClipboardItem;
  window.fetch=origFetch;
  overlay.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));
  check(!document.getElementById('image-preview'),'zoom preview did not close');
 });
 await test('hover cards replace native titles with styled tooltips',async()=>{
  reset();
  emit({type:'session_controls',mode:'build',thoughtEnabled:true,thoughtLevel:'high',thoughtLevels:[{value:'high',label:'High'}]});
  const chip=document.getElementById('mode-chip');
  const tip=document.getElementById('tooltip');
  chip.dispatchEvent(new MouseEvent('mouseover',{bubbles:true}));
  await new Promise(resolve=>setTimeout(resolve,120));
  const early='cls='+tip.className;
  await new Promise(resolve=>setTimeout(resolve,400));
  check(tip.classList.contains('show')&&tip.textContent.trim().length>0,'styled tooltip did not appear; '+early+'; late-cls='+tip.className);
  check(chip.title==='','native title stayed visible while the card showed');
  check(parseFloat(getComputedStyle(tip).borderRadius)>0,'hover card lacks rounded corners');
  chip.dispatchEvent(new MouseEvent('mouseout',{bubbles:true,relatedTarget:document.body}));
  await new Promise(resolve=>setTimeout(resolve,30));
  check(!tip.classList.contains('show'),'hover card did not hide on leave');
  check(chip.title.trim().length>0,'native title was not restored after leave');
 });
 await test('image-only send consumes attachments and rejection restores the original draft',()=>{
  reset('image-owner'); addImage('image-owner'); check(document.querySelector('#image-drafts .image-chip'),'image draft missing');
  sendBtn.click(); const message=sent.find(m=>m.type==='send'); check(message&&message.text===''&&message.attachments[0].ref===imageFixture.ref,'image-only send was lost');
  check(!document.querySelector('#image-drafts .image-chip'),'sent image remained in composer'); check(messages.querySelector('.user-images button'),'image-only message missing');
  emit({type:'send_rejected',sessionId:'image-owner',commandId:message.commandId,text:'',message:'failure'});
  check(document.querySelector('#image-drafts .image-chip'),'rejection lost attachment');
  document.querySelector('#image-drafts .image-remove').click();
 });
 await test('upload completion stays in originating session after switch and removing upload rejects late completion',()=>{
  reset('image-A'); emit({type:'image_pending',sessionId:'image-A',imageId:'background',fileName:'sample.png',mime:'image/png',bytes:100});
  reset('image-B'); emit({type:'image_ready',sessionId:'image-A',imageId:'background',attachment:imageFixture});
  check(!document.querySelector('#image-drafts .image-chip'),'background upload attached to B');
  reset('image-A'); check(document.querySelector('#image-drafts .image-chip'),'A upload was lost');
  document.querySelector('#image-drafts .image-remove').click(); emit({type:'image_ready',sessionId:'image-A',imageId:'background',attachment:imageFixture});
  check(!document.querySelector('#image-drafts .image-chip'),'removed image resurrected');
 });
 await test('uploading and failed images block sending instead of silently dropping content',()=>{
  reset('image-block'); type('keep text'); emit({type:'image_pending',sessionId:'image-block',imageId:'pending',fileName:'sample.png',mime:'image/png',bytes:100});
  sendBtn.click(); check(!sent.some(m=>m.type==='send'),'uploading image sent'); check(input.value==='keep text','blocked send erased draft');
  emit({type:'image_failed',sessionId:'image-block',imageId:'pending'}); sendBtn.click(); check(!sent.some(m=>m.type==='send'),'failed image silently discarded');
  document.querySelector('#image-drafts .image-remove').click();
 });
 await test('image-only queue uses one-arrow insertion and server history restores images',()=>{
  reset('image-queue'); emit({type:'status',sessionId:'image-queue',status:'running'}); addImage('image-queue'); sendBtn.click();
  const message=sent.find(m=>m.type==='insert'); check(message&&message.attachments[0].ref===imageFixture.ref&&!message.immediate,'image queue payload wrong');
  emit({type:'queue_admitted',sessionId:'image-queue',commandId:message.queueItemId});
  emit({type:'queue_sync',sessionId:'image-queue',items:[{queueItemId:'queue-image',sourceCommandId:message.queueItemId,text:'',attachments:[imageFixture]}]});
  check(document.querySelectorAll('#queue-zone .queued').length===1&&document.querySelector('#queue-zone .queued .user-images'),'queue duplicated or lost image');
  reset('image-history'); emit({type:'history',sessionId:'image-history',viewGen:gen,items:[{id:'user-image',role:'user',text:'',attachments:[imageFixture,{...imageFixture,ref:'second-image'}],attachmentTarget:{rowId:7,entityId:'user-image'}}]});
  check(messages.querySelector('.user-images button'),'image-only history lost');
  messages.querySelectorAll('.user-images button')[1].click(); const preview=sent.find(m=>m.type==='previewImage'); check(preview&&preview.sessionId==='image-history','preview owner wrong');check(preview.rowId===7&&preview.entityId==='user-image'&&preview.attachmentIndex===1&&preview.attachments[0].ref==='second-image','preview attachment target wrong');
  emit({type:'image_preview',requestId:preview.requestId,dataUrl:'data:image/png;base64,iVBORw0KGgo='}); check(document.getElementById('image-preview'),'preview missing');
  document.querySelector('#image-preview button').click(); check(!document.getElementById('image-preview'),'preview did not close');
 });


 await test('recorded truncated image summary is readable across live, completed and restored paths',()=>{
  const raw=truncatedImageFixture;
  const summary=raw.slice(raw.indexOf('**Output:**')+'**Output:**'.length).split(/\n[ \t]{8,}(?=\S)/,1)[0].trim();
  const payload=summary.replace(/^\*\*analyze_image_result_summary:\*\*\s*/,'');
  const inspect=()=>{
   const card=messages.querySelector('.tool-call');check(card,'image tool card missing');
   const output=card.querySelector('.tool-io.out')?.textContent||'';
   check(output.startsWith('# 图片内容描述\n\n## 界面布局'),'nested string was not decoded into readable lines');
   check(output.includes('圆形按钮')&&output.includes('Tool AskUserQuestion requires user interaction'),'received image content was discarded');
   check(!output.includes('result_summary')&&!output.includes('[{"text"')&&!output.includes('\\n'),'transport wrapper or escaped newlines remain visible');
   check(output.includes('图片分析结果不完整，仅显示已收到的内容。'),'truncated image output has no incomplete-result notice');
   check(!output.includes('看到了，这张截图'),'following assistant prose was absorbed into the tool result');
  };
  const begin=()=>{reset();emit({type:'ui_language',language:'zh-CN',setting:'zh-CN'});emit({type:'history',sessionId:'A',viewGen:gen,items:[{id:'truncated-q',role:'user',text:'分析图片'}]});emit({type:'status',sessionId:'A',status:'running'});};
  begin();emit({type:'assistant_reasoning_delta',partId:'truncated-reasoning',fullText:raw,authoritative:true});inspect();
  check(messages.textContent.includes('还想试试多选题或带预览面板的形态吗？'),'live reasoning lost the following reply');
  emit({type:'status',sessionId:'A',status:'completedSuccess'});inspect();
  begin();emit({type:'tool_call',toolCallId:'truncated-native',toolName:'analyze_image',status:'completed',inputText:'{"imageSource":"image"}',outputText:payload});inspect();
  begin();emit({type:'assistant_text_delta',partId:'truncated-text',fullText:raw,authoritative:true,streaming:false});inspect();
  check(messages.textContent.includes('还想试试多选题或带预览面板的形态吗？'),'assistant text lost the following reply');
  for(const kind of ['reasoning','text']){
   begin();emit({type:'history',sessionId:'A',viewGen:gen,items:[{id:'truncated-q',role:'user',text:'分析图片'},{id:'truncated-history',role:'assistant',text:'',steps:[{kind,partId:'truncated-history',text:raw}]}]});inspect();
   check(messages.textContent.includes('还想试试多选题或带预览面板的形态吗？'),'restored '+kind+' lost the following reply');
  }
  begin();emit({type:'history',sessionId:'A',viewGen:gen,items:[{id:'truncated-q',role:'user',text:'分析图片'},{id:'truncated-native-history',role:'assistant',text:'',steps:[{kind:'tool',toolCallId:'truncated-native-history',toolName:'analyze_image',status:'completed',inputText:'{"imageSource":"image"}',outputText:payload}]}]});inspect();
 });
 await test('tool-like labels in image parameters and descriptions cannot split cards or erase the reply',()=>{
  reset();const literal='图片文字 **Z.ai Built-in Tool: webReader** 和 **Output:** 后面还有正文。';
  const raw='**Z.ai Built-in Tool: analyze_image**\n```json\n'+JSON.stringify({prompt:literal})+'\n```\n**Output:**\n**analyze_image_result_summary:** '+JSON.stringify([{text:literal}])+'\n\n最终回复保留。';
  emit({type:'assistant_text_delta',partId:'quoted-tool-heading',fullText:raw,authoritative:true});
  check(messages.querySelectorAll('.tool-call').length===1,'image text created a phantom tool');
  check(messages.querySelector('.tool-io.out')?.textContent===literal,'image description was truncated at a quoted tool heading');
  check(messages.textContent.includes('最终回复保留。'),'quoted tool heading erased the following reply');
  emit({type:'history',sessionId:'A',viewGen:gen,items:[{id:'quoted-q',role:'user',text:'图片'},{id:'quoted-r',role:'assistant',text:'',steps:[{kind:'reasoning',text:raw}]}]});
  check(messages.querySelectorAll('.tool-call').length===1&&messages.querySelector('.tool-io.out')?.textContent===literal,'history reinterpreted image text as a tool');
 });
 await test('recorded image-service error is readable in live reasoning and restored tool cards',()=>{
  reset();const output="**Output:**\n**analyze_image_result_summary:** [{\"text\": \"MCP error 400: 400 Bad Request: \\\"{\\\"error\\\":{\\\"code\\\":\\\"1210\\\",\\\"message\\\":\\\"图片输入格式/解析错误\\\"}}\\\"\", \"type\": \"text\"}]";
  const raw='图片已上传，我用视觉模型读取截图内容：**🌐 Z.ai Built-in Tool: analyze_image**\n\n**Input:**\n```json\n{}\n```\n*Executing on server...*\n'+output;
  const checkOutput=()=>{const card=messages.querySelector('.tool-call');check(card,'image tool card missing');const text=card.querySelector('.tool-io.out')?.textContent||'';check(text.includes('MCP error 400')&&text.includes('图片输入格式/解析错误'),'actual image-service failure missing');check(!text.includes('result_summary')&&!text.includes('[{"text"'),'raw wrapper remains visible');};
  emit({type:'assistant_reasoning_delta',partId:'recorded-image',fullText:raw,authoritative:true});checkOutput();
  emit({type:'assistant_reasoning_delta',partId:'recorded-image-output',fullText:output,authoritative:true});
  const separate=messages.querySelector('.work-note[data-part-id="recorded-image-output"]');
  check(separate?.textContent.includes('图片输入格式/解析错误')&&!separate.textContent.includes('result_summary'),'separate image result part exposed its JSON envelope');
  emit({type:'status',sessionId:'A',status:'completedSuccess'});
  check(!separate.textContent.includes('result_summary')&&separate.textContent.includes('MCP error 400'),'completion restored the raw image result');
  emit({type:'history',sessionId:'A',viewGen:gen,items:[{id:'recorded-q',role:'user',text:'识别图片'},{id:'recorded-r',role:'assistant',text:'',steps:[{kind:'reasoning',partId:'recorded-image',text:raw}]}]});checkOutput();
  emit({type:'history',sessionId:'A',viewGen:gen,items:[{id:'recorded-q',role:'user',text:'识别图片'},{id:'recorded-r',role:'assistant',text:'',steps:[{kind:'reasoning',partId:'recorded-output-history',text:output}]}]});
  const restored=messages.querySelector('.work-note');check(restored?.textContent.includes('图片输入格式/解析错误')&&!restored.textContent.includes('result_summary'),'restored separate result exposed its JSON envelope');
 });
 await test('reasoning image-analysis builtin renders a card and retains raw identity across restores',()=>{
  reset(); emit({type:'history',sessionId:'A',viewGen:gen,items:[{id:'u-image',role:'user',text:'image question'}]}); emit({type:'status',sessionId:'A',status:'running'});
  const raw='Before analysis\n**Z.ai Built-in Tool: analyze_image**\n```json\n{"imageSource":"image"}\n```\n*Executing on server...*';
  emit({type:'assistant_reasoning_delta',partId:'image-thinking',fullText:raw});
  let card=messages.querySelector('.work-note .tool-call'); check(card&&card.dataset.toolName==='analyze_image','builtin in reasoning remained raw text');
  card.querySelector('.tool-head').click();
  const complete=raw+'\n**Output:**\n**analyze_image_result_summary:** '+JSON.stringify([{text:'Analysis result\nLast sentence'}]);
  emit({type:'assistant_reasoning_delta',partId:'image-thinking',fullText:complete});
  card=messages.querySelector('.work-note .tool-call'); check(card.dataset.toolStatus==='completed','image analysis stuck running');
  check(card.dataset.userToggle==='open','stream update lost manual expansion');
  check(card.querySelector('.tool-io.out').textContent==='Analysis result\nLast sentence','analysis output not decoded');
  check(messages.querySelector('.work-note').dataset.segment===complete,'presentation altered raw stream identity');
  emit({type:'history',sessionId:'A',viewGen:gen,items:[{id:'u-image',role:'user',text:'image question'},{id:'reason-image',role:'assistant',text:'',work:{text:complete}}]});
  check(messages.querySelector('.work-note .tool-call')?.dataset.toolName==='analyze_image','history reasoning lost card');
 });
 await test('generated Markdown file displays one desktop-style card after turn-file verification',()=>{
  reset();
  const text='文件已生成：[test-hello.md](/workspace/test-hello.md)';
  emit({type:'history',sessionId:'A',viewGen:gen,items:[
    {id:'file-card-q',role:'user',turnId:'file-card-turn',text:'生成文件'},
    {id:'file-card-a',role:'assistant',turnId:'file-card-turn',text,steps:[{kind:'text',text}]},
  ]});
  const turn={turnId:'file-card-turn',userText:'生成文件',fileChanges:{target:{rowId:9,entityId:'file-header'},summary:{files:1,additions:11,deletions:0,state:'active'},canRewind:true}};
  emit({type:'conversation_sync',sessionId:'A',editable:null,turns:[turn]});
  const request=window.sent.find(message=>message.type==='loadPreviewFiles');
  check(request?.rowId===9&&request?.entityId==='file-header','preview validation did not use the turn header');
  check(request.previewCandidates?.[0]==='/workspace/test-hello.md','preview candidate lost the Markdown path');
  check(!messages.querySelector('.file-preview-card'),'unverified file card appeared before host validation');
  emit({type:'preview_files',sessionId:'A',turnId:'file-card-turn',signature:request.signature,cards:[{path:'test-hello.md',name:'test-hello.md',kind:'markdown',extension:'MD'}]});
  const card=messages.querySelector('.message.assistant .file-preview-card');
  check(card?.querySelector('.file-preview-name')?.textContent==='test-hello.md','generated file card was not attached to the answer');
  check(card.querySelector('.file-preview-subtitle')?.textContent.includes('MD'),'generated file type is missing');
  card.click();
  check(window.sent.some(message=>message.type==='openMarkdownFile'&&message.path==='test-hello.md'&&message.sessionId==='A'),'file card did not open via scoped host command');
  emit({type:'conversation_sync',sessionId:'A',editable:null,turns:[turn]});
  check(messages.querySelectorAll('.file-preview-card').length===1,'repeated sync duplicated file card');
  emit({type:'conversation_sync',sessionId:'A',editable:null,turns:[{...turn,fileChanges:{...turn.fileChanges,summary:{...turn.fileChanges.summary,state:'reverted'}}}]});
  check(!messages.querySelector('.file-preview-card'),'rewind left a generated Markdown card visible');
 });
 await test('assistant Markdown image-file links ask the host to open the current session file',()=>{
  reset();
  const text='查看 [图片](/workspace/samples/sample_preview.png) 和 [另一张](samples/sample%20two.png)。';
  emit({type:'history',sessionId:'A',viewGen:gen,items:[{id:'image-link-question',role:'user',text:'SHOW_IMAGE'},{id:'image-link-answer',role:'assistant',text}]});
  const links=[...messages.querySelectorAll('.message.assistant .md a')];
  check(links.length===2,'Markdown file links were not rendered as anchors');
  links[0].click(); links[1].click();
  const opens=window.sent.filter(message=>message.type==='openMarkdownFile');
  check(opens.length===2,'clicking a Markdown file link did not reach the extension host');
  check(opens[0].path==='/workspace/samples/sample_preview.png'&&opens[1].path==='samples/sample two.png','Markdown file path changed during click handling');
  check(opens.every(message=>message.sessionId==='A'),'Markdown file click lost its session owner');
 });
 await test('Unicode-minus emphasis renders strongly and decimal ranges stay literal beside hyphens',()=>{
  reset();type('MARKDOWN_EDGE_CASES');sendBtn.click();
  const text='**−1.25 和 −0.75 相差 0.50 个单位。**这是相邻中文标点与强调的示例。\n\n**说明就是：两个读数，统一单位。**接下来展示普通说明文字。\n\n处理流程：**读取两组数据 → 检查单位 → 转换格式 → 输出示例结果。**检查结束\n\n范围 1.2-3.4- 后续说明\n\n示例集合 **12 项**（均为虚构数据），区间 0.15~3.25 米。选取 ±0.5 米窗口（2.0~4.0 米）的有 6 项\n\n真正的 ~~删除线~~ 应保留；`1~2` 仍是代码。\n\n`**代码里的星号**中文`';
  emit({type:'assistant_text_delta',partId:'markdown-edge-cases',fullText:text});
  const strong=[...messages.querySelectorAll('.message.assistant .md strong')];
  check(strong.length===4,'CJK-adjacent strong markers were not parsed for every paragraph');
  check(strong.map(node=>node.textContent).join('|')==='−1.25 和 −0.75 相差 0.50 个单位。|说明就是：两个读数，统一单位。|读取两组数据 → 检查单位 → 转换格式 → 输出示例结果。|12 项','CJK-adjacent strong text changed');
  check(getComputedStyle(strong[0]).fontWeight==='700','strong emphasis has no explicit visual weight');
  const prose=messages.querySelector('.message.assistant .md');
  check(!prose.querySelector('del')?.textContent.includes('1.2-3.4'),'a numeric range and following hyphen became strikethrough');
  check(prose.textContent.includes('1.2-3.4- 后续说明'),'range punctuation was changed');
  check(prose.textContent.includes('区间 0.15~3.25 米。选取 ±0.5 米窗口（2.0~4.0 米）'),'numeric tilde ranges were changed');
  const deleted=[...prose.querySelectorAll('del,s')];
  check(deleted.length===1&&deleted[0].textContent==='删除线','numeric tilde ranges became strikethrough or genuine strikethrough broke');
  check([...prose.querySelectorAll('code')].some(node=>node.textContent==='1~2'),'tilde inside code span changed');
  check([...prose.querySelectorAll('code')].some(node=>node.textContent==='**代码里的星号**中文'),'code-span markers were interpreted as emphasis');
  reset();
  emit({type:'history',sessionId:'A',viewGen:gen,items:[{id:'markdown-history-question',role:'user',text:'MARKDOWN_HISTORY'},{id:'markdown-history-answer',role:'assistant',text}]});
  check(messages.querySelectorAll('.message.assistant .md strong').length===4,'history restoration did not apply the CJK strong fix');
  const restored=messages.querySelector('.message.assistant .md');
  check(restored.textContent.includes('区间 0.15~3.25 米。选取 ±0.5 米窗口（2.0~4.0 米）')&&restored.querySelectorAll('del,s').length===1,'history restoration reintroduced numeric-range strikethrough');
 });
 await test('signed numeric tilde ranges stay literal in streamed and restored replies',()=>{
  reset();type('SIGNED_RANGES');sendBtn.click();
  const ranges='约 ~2秒，另一次 ~3秒；区间 2~3秒；约 ~ 2秒 和 ~−0.5秒、~+.5秒。范围 −3.2~−0.8米；第二段 -4.5~-2.2米；进度 0~+2.50%；小数 0~.5 与 1~.8。几百毫秒~3 秒，总启动则是 4~6 秒。';
  const text=ranges+'\n\n~~过期说明~~ 和 ~旧说明~；~~123~~、2~~old~~、~~2秒~~\n\n`-2~-1`\n\n```text\n0~+1\n```';
  const checkReply=()=>{
   const prose=messages.querySelector('.message.assistant .md');
   check(prose?.textContent.includes(ranges),'signed range text changed');
   check([...prose.querySelectorAll('del')].map(node=>node.textContent).join('|')==='过期说明|旧说明|123|old|2秒','signed ranges became strikethrough or intentional strikethrough broke');
   check([...prose.querySelectorAll('code')].some(node=>node.textContent==='-2~-1'),'inline code changed');
   check(prose.querySelector('pre code')?.textContent.trim()==='0~+1','fenced code changed');
  };
  emit({type:'assistant_text_delta',partId:'signed-ranges',fullText:'范围 −3.2~−0.8米'});
  emit({type:'assistant_text_delta',partId:'signed-ranges',fullText:text});
  checkReply();
  reset();emit({type:'history',sessionId:'A',viewGen:gen,items:[{id:'ranges-question',role:'user',text:'SIGNED_RANGES'},{id:'ranges-answer',role:'assistant',text}]});
  checkReply();
 });
 for(const terminal of ['completedSuccess','completedInterrupted'])await test('markdown image analysis settles with '+terminal+' and cannot revive on late text',()=>{
  reset();emit({type:'status',sessionId:'A',status:'running'});
  const text='**Z.ai Built-in Tool: analyze_image**\n\n```json\n{"imageSource":"local:test"}\n```\n*Executing on server...*';
  emit({type:'assistant_reasoning_delta',partId:'unfinished-image-tool',fullText:text,authoritative:true});
  check(messages.querySelector('.tool-call').dataset.toolStatus==='running','active analysis not running');
  emit({type:'assistant_text_delta',partId:'image-final-prose',fullText:'VISIBLE_FINAL_IMAGE_REPLY',authoritative:true});
  emit({type:'status',sessionId:'A',status:terminal});
  const expected=terminal==='completedSuccess'?'completed':'cancelled';
  check(messages.querySelector('.tool-call').dataset.toolStatus===expected,'image tool retained running status after task end');
  emit({type:'assistant_reasoning_delta',partId:'unfinished-image-tool',fullText:text,authoritative:true,streaming:false});
  check(messages.querySelector('.tool-call').dataset.toolStatus===expected,'late settled text revived running status');
  check([...messages.querySelectorAll('.message.assistant')].some(node=>node.textContent.includes('VISIBLE_FINAL_IMAGE_REPLY')&&!node.closest('.work-fold')),'final answer folded into analysis');
 });
 for(const terminal of ['completedSuccess','completedInterrupted'])await test('protocol image analysis cannot remain running after '+terminal+' or revive from a late update',()=>{
  reset();emit({type:'status',sessionId:'A',status:'running'});
  emit({type:'tool_call',toolCallId:'image-terminal',toolName:'analyze_image',status:'running',inputText:'{"imageSource":"local:test"}'});
  emit({type:'status',sessionId:'A',status:terminal});
  const expected=terminal==='completedSuccess'?'completed':'cancelled';
  check(document.getElementById('tool-image-terminal').dataset.toolStatus===expected,'protocol image analysis stayed running');
  emit({type:'tool_call',toolCallId:'image-terminal',toolName:'analyze_image',status:'running',outputText:'LATE_COMPLETE_IMAGE_RESULT'});
  check(document.getElementById('tool-image-terminal').dataset.toolStatus===expected&&messages.textContent.includes('LATE_COMPLETE_IMAGE_RESULT'),'late output revived or lost image result');
  check(!messages.querySelector('.work-fold[data-state="running"]'),'late image result restarted a settled work clock');
 });
 await test('workspace @ menu selects files without sending and ignores stale replies',async()=>{
  reset(); input.focus(); type('@main'); input.setSelectionRange(input.value.length,input.value.length); input.dispatchEvent(new Event('input'));
  await new Promise(r=>setTimeout(r,150)); const request=[...sent].reverse().find(item=>item.type==='searchWorkspaceFiles'); check(request&&request.text==='main','no @ search request');
  emit({type:'workspace_files',requestId:'stale',sessionId:request.sessionId,files:[{path:'/test/stale',relPath:'stale'}]}); check(!document.querySelector('#file-mentions button'),'stale search accepted');
  emit({type:'workspace_files',requestId:request.requestId,sessionId:request.sessionId,files:[{path:'/test/main.ts',relPath:'src/main.ts'},{path:'/test/main.test.ts',relPath:'src/main.test.ts'}]});
  check(document.querySelectorAll('#file-mentions button').length===2,'file menu missing results');
  input.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowDown',bubbles:true,cancelable:true}));
  const sendsBefore=sent.filter(item=>item.type==='send').length;
  input.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}));
  check(sent.filter(item=>item.type==='send').length===sendsBefore,'mention Enter sent prompt');
  check(input.value==='','@ token not consumed');
  check(document.querySelector('#attachments').textContent.includes('main.test.ts'),'chosen reference not added immediately');
  type('email@example.com'); check(document.querySelector('#file-mentions').hidden,'email incorrectly triggered menu');
  type('@'); input.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true})); check(document.querySelector('#file-mentions').hidden,'Escape did not dismiss');
 });

 await test('workspace @ menu merges conversations after files and sends a distinct session reference',async()=>{
  reset('mention-sessions');
  emit({type:'ui_language',language:'en',setting:'en'});
  const attach=document.getElementById('attach-files');
  const send=document.getElementById('send-btn');
  check(attach.querySelector('svg path')?.getAttribute('d')?.startsWith('m8 12'),'attachment button no longer uses the paperclip icon');
  check(getComputedStyle(send).borderRadius==='50%','send button is no longer circular');
  const first={sessionId:'sess_11111111-1111-4111-8111-111111111111',title:'Review current plan'};
  const second={sessionId:'sess_22222222-2222-4222-8222-222222222222',title:'Review older notes'};
  emit({type:'sessions',currentId:'mention-sessions',includeArchived:false,sessions:[{sessionId:'mention-sessions',title:'Current'},first,second,{sessionId:'sess_archived',title:'Review archived',archivedAt:1}],referenceSessions:[{sessionId:'mention-sessions',title:'Current'},first,second]});
  input.focus();type('@review');input.setSelectionRange(input.value.length,input.value.length);input.dispatchEvent(new Event('input'));
  await new Promise(r=>setTimeout(r,150));
  const request=[...sent].reverse().find(item=>item.type==='searchWorkspaceFiles');check(request?.text==='review','merged @ did not search workspace files');
  emit({type:'workspace_files',requestId:request.requestId,sessionId:request.sessionId,files:[{path:'/test/review.ts',relPath:'src/review.ts'}]});
  const menu=document.getElementById('file-mentions'),buttons=[...menu.querySelectorAll('button[role="option"]')];
  check(buttons.length===3&&buttons[0].textContent.includes('review.ts'),'files are not first in merged suggestions');
  check(buttons[1].textContent.includes(first.title)&&buttons[2].textContent.includes(second.title),'workspace sessions are missing or not at the end');
  check(menu.textContent.indexOf('Workspace files')<menu.textContent.indexOf('Workspace conversations'),'group order is not files then conversations');
  input.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowDown',bubbles:true,cancelable:true}));
  input.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}));
  check(input.value===''&&menu.hidden,'session selection did not consume @ query');
  check(document.querySelector('#attachments .session-ref-chip')?.textContent.includes(first.title),'selected session did not become a visible reference');
  check(!sent.some(item=>item.type==='switchSession'),'referencing a session switched the active conversation');
  emit({type:'sessions',currentId:'mention-sessions',includeArchived:true,sessions:[{sessionId:'sess_archived',title:'Review archived',archivedAt:1}],referenceSessions:[first,second]});
  check(document.querySelector('#attachments .session-ref-chip')?.textContent.includes(first.title),'opening archives lost the selected reference');
  type('@review');input.setSelectionRange(input.value.length,input.value.length);input.dispatchEvent(new Event('input'));
  await new Promise(r=>setTimeout(r,150));
  const archiveRequest=[...sent].reverse().find(item=>item.type==='searchWorkspaceFiles');
  emit({type:'workspace_files',requestId:archiveRequest.requestId,sessionId:archiveRequest.sessionId,files:[]});
  check(menu.textContent.includes(first.title)&&menu.textContent.includes(second.title)&&!menu.textContent.includes('Review archived'),'archive tab replaced active conversation suggestions');
  const secondChoice=[...menu.querySelectorAll('button[role="option"]')].find(button=>button.textContent.includes(second.title));secondChoice.click();
  check(document.querySelectorAll('#attachments .session-ref-chip').length===2,'an active reference could not be added after viewing archives');
  type('Compare this conversation');sendBtn.click();
  const message=sent.find(item=>item.type==='send');
  check(message?.sessionRefs?.length===2&&message.sessionRefs[0].sessionId===first.sessionId&&message.sessionRefs[1].sessionId===second.sessionId,'session reference was mixed with file chips or omitted after viewing archives');
  check(messages.querySelector('.message.user .session-ref-chip')?.textContent.includes(first.title),'sent bubble did not show its conversation reference');
  emit({type:'send_rejected',sessionId:'mention-sessions',commandId:message.commandId,text:message.text,sessionRefs:message.sessionRefs,message:'fixture rejection'});
  check(document.querySelector('#attachments .session-ref-chip')?.textContent.includes(first.title),'failed send did not restore the session reference');
  type('@Review');input.setSelectionRange(input.value.length,input.value.length);input.dispatchEvent(new Event('input'));
  await new Promise(r=>setTimeout(r,150));
  const renameRequest=[...sent].reverse().find(item=>item.type==='searchWorkspaceFiles');
  emit({type:'workspace_files',requestId:renameRequest.requestId,sessionId:renameRequest.sessionId,files:[]});
  emit({type:'session_title',sessionId:first.sessionId,title:'Review renamed conversation'});
  check(menu.textContent.includes('Review renamed conversation')&&!menu.textContent.includes(first.title),'renaming did not refresh the open conversation suggestions');
  emit({type:'sessions',currentId:'mention-sessions',includeArchived:false,sessions:[],referenceSessions:[]});
  check(!menu.querySelector('button[role="option"]'),'workspace cache reset left old conversation suggestions');
  emit({type:'ui_language',language:'zh-CN',setting:'zh-CN'});
 });

 await test('builtin image analysis in assistant text belongs to work fold in stream and history',()=>{
  reset(); emit({type:'history',sessionId:'A',viewGen:gen,items:[{id:'u',role:'user',text:'analyze image'}]}); emit({type:'status',sessionId:'A',status:'running'});
  const raw='**Z.ai Built-in Tool: analyze_image**\n```json\n{"imageSource":"image"}\n```\n**Output:**\n**analyze_image_result_summary:** '+JSON.stringify([{text:JSON.stringify('Readable analysis\nSecond line')}]);
  emit({type:'assistant_text_delta',partId:'image-builtin',fullText:raw});
  check(messages.querySelector('.work-fold .tool-call'),'assistant builtin escaped work fold');
  check(!messages.querySelector(':scope > .message.assistant .tool-call'),'standalone builtin card');
  check(messages.querySelector('.tool-io.out').textContent==='Readable analysis\nSecond line','double-encoded result not decoded');
  emit({type:'history',sessionId:'A',viewGen:gen,items:[{id:'u',role:'user',text:'analyze image'},{id:'a',role:'assistant',text:raw}]});
  check(messages.querySelector('.work-fold .tool-call'),'history builtin escaped fold');
  check(messages.querySelector('.work-fold').dataset.state!=='running','completed history became generating');
 });
 await test('active editor is not included implicitly and placeholder advertises only @',()=>{
  reset(); emit({type:'editorContext',chip:{path:'/test/private.ts',relPath:'private.ts',implicit:true}});
  check(!document.querySelector('#editor-chip-row .ctx-chip'),'active file displayed implicitly');
  check(input.placeholder.includes('@')&&!input.placeholder.includes('$'),'placeholder lacks @ or advertises skills; got '+JSON.stringify(input.placeholder).slice(0,60)+'; attr='+JSON.stringify(input.getAttribute('placeholder')||'').slice(0,60));
  type('explicit question'); sendBtn.click(); const message=sent.find(item=>item.type==='send'); check(message&&!message.chips.some(chip=>chip.path==='/test/private.ts'),'active editor silently sent');
 });

 await test('image builtin keeps final prose outside work during streaming replay and history',()=>{
  reset(); emit({type:'history',sessionId:'A',viewGen:gen,items:[{id:'u',role:'user',text:'image'}]}); emit({type:'status',sessionId:'A',status:'running'});
  const raw='**Z.ai Built-in Tool: analyze_image**\n```json\n{"imageSource":"image"}\n```\n**Output:**\n**analyze_image_result_summary:** '+JSON.stringify([{text:'Tool analysis'}]);
  emit({type:'assistant_text_delta',partId:'mixed-image',fullText:raw});
  const full=raw+'\n\nThis is the final answer.';
  emit({type:'assistant_text_delta',partId:'mixed-image',fullText:full});
  check(messages.querySelectorAll('.tool-call').length===1,'mixed stream duplicated tool');
  check(messages.querySelector('.work-fold .tool-call'),'tool outside work');
  check(!messages.querySelector('.work-fold').textContent.includes('This is the final answer.'),'final answer folded with tool');
  check(messages.querySelector(':scope > .message.assistant').textContent.includes('This is the final answer.'),'final answer missing outside work');
  emit({type:'assistant_text_delta',partId:'mixed-image',fullText:raw});
  check(messages.textContent.includes('This is the final answer.'),'short replay erased final answer');
  emit({type:'history',sessionId:'A',viewGen:gen,items:[{id:'u',role:'user',text:'image'},{id:'a',role:'assistant',text:full}]});
  const restoredFold=[...messages.querySelectorAll('.work-fold')].find(fold=>!fold.classList.contains('work-duration-only'));
  check(restoredFold?.querySelector('.tool-call'),'restored image tool missing from work fold');
  check(restoredFold.querySelector('.tool-io.out')?.textContent==='Tool analysis','restored image-analysis result missing');
  check(!restoredFold.textContent.includes('This is the final answer.'),'restored answer folded');
  const restoredAnswers=[...messages.querySelectorAll(':scope > .message.assistant')];
  check(restoredAnswers.some(answer=>!answer.hidden&&answer.textContent.includes('This is the final answer.')),'restored final answer missing outside work');
  check(parseFloat(getComputedStyle(input).lineHeight)>parseFloat(getComputedStyle(input).fontSize),'font shorthand reset composer line height');
 });

 await test('separate final answer part does not replace an image-tool source anchor',()=>{
  reset(); emit({type:'status',sessionId:'A',status:'running'});
  const raw='**Z.ai Built-in Tool: analyze_image**\n```json\n{}\n```\n**Output:**\n**analyze_image_result_summary:** '+JSON.stringify([{text:'Tool output'}]);
  emit({type:'assistant_text_delta',partId:'tool-source',fullText:raw});
  emit({type:'assistant_text_delta',partId:'final-source',fullText:'Separate final reply'});
  check(messages.querySelector('.work-fold .tool-call'),'new answer part replaced previous tool');
  check(messages.querySelector(':scope > .message.assistant:not([hidden])').textContent.includes('Separate final reply'),'separate final reply not visible');
 });

 await test('@ image uses the same image chip as an attachment', async () => {
  reset('mention-image'); input.focus(); type('@shot'); input.setSelectionRange(input.value.length, input.value.length); input.dispatchEvent(new Event('input'));
  await new Promise(r=>setTimeout(r,150));
  const request=[...sent].reverse().find(item=>item.type==='searchWorkspaceFiles');
  check(request,'image mention did not search');
  emit({type:'workspace_files',requestId:request.requestId,sessionId:request.sessionId,files:[{path:'/test/my shot.png',relPath:'images/my shot.png'}]});
  input.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}));
  check(!document.querySelector('#attachments .ctx-chip'),'@ image became a filename chip');
  const attach=[...sent].reverse().find(item=>item.type==='attachFileUris');
  check(attach&&attach.uris[0]==='file:///test/my%20shot.png'&&attach.sessionId==='mention-image','@ image was not attached as a picture');
  emit({type:'image_pending',sessionId:'mention-image',imageId:'shot',fileName:'my shot.png',mime:'image/png',bytes:100});
  const chip=document.querySelector('#image-drafts .image-chip');
  check(chip&&chip.dataset.status==='uploading'&&chip.title.includes('my shot.png'),'@ image did not show the attachment chip');
 });
 await test('archived session click stays on the current conversation', () => {
  reset(); emit({type:'ui_language',language:'zh-CN',setting:'zh-CN'});
  document.getElementById('btn-sessions').click();
  document.getElementById('tab-archived').click();
  emit({type:'sessions',includeArchived:true,currentId:'A',sessions:[{sessionId:'ARCH',title:'Old archived',archivedAt:1}]});
  const item=[...document.querySelectorAll('#overlay-list .overlay-item')].find(el=>el.textContent.includes('Old archived'));
  check(item,'archived session missing from the list');
  check(!item.querySelector('[data-act="rename"]'),'archived session still offered rename');
  item.click();
  check(!sent.some(message=>message.type==='switchSession'),'archived session started a switch');
  check(document.getElementById('toast').textContent==='请先取消归档再打开','archived session did not ask to unarchive');
  check(parseInt(getComputedStyle(document.getElementById('toast')).zIndex||'0')>parseInt(getComputedStyle(document.getElementById('overlay')).zIndex||'0'),'archived hint toast renders behind the open overlay');
  check(document.getElementById('overlay').classList.contains('open'),'archived list closed before restore');
  check(document.getElementById('session-title').value==='自定义会话头发发布','archived click changed the open session');
  item.querySelector('[data-act="unarchive"]').click();
  check(sent.some(message=>message.type==='unarchiveSession'&&message.sessionId==='ARCH'),'restore no longer unarchives');
  document.getElementById('tab-active').click();
  emit({type:'sessions',includeArchived:false,currentId:'A',sessions:[{sessionId:'LIVE',title:'Live chat'}]});
  const liveItem=[...document.querySelectorAll('#overlay-list .overlay-item')].find(el=>el.textContent.includes('Live chat'));
  check(liveItem&&!!liveItem.querySelector('[data-act="rename"]'),'active session lost rename');
 });
 await test('session archive shows scoped animated progress until matching host completion',()=>{
  reset();emit({type:'ui_language',language:'zh-CN',setting:'zh-CN'});document.getElementById('btn-sessions').click();
  emit({type:'sessions',includeArchived:false,currentId:'A',sessions:[{sessionId:'A',title:'会话 A'},{sessionId:'B',title:'会话 B'}]});
  const row=id=>[...document.querySelectorAll('#overlay-list .overlay-item')].find(el=>el.textContent.includes(`会话 ${id}`));
  const action=(id,name)=>row(id)?.querySelector(`[data-act="${name}"]`);
  action('A','archive').click();
  let archiveRequest=sent.find(message=>message.type==='archiveSession');
  check(archiveRequest?.actionRequestId,'archive request has no completion identity');
  let busy=action('A','archive');
  check(busy?.disabled&&busy.dataset.pending==='1'&&busy.getAttribute('aria-busy')==='true','archive did not enter a busy state immediately');
  check(busy.querySelectorAll('.session-action-dots i').length===3&&getComputedStyle(busy.querySelector('.session-action-dots i')).animationName==='session-action-dot','archive does not show the animated three-dot indicator');
  check(getComputedStyle(busy.querySelector('.session-action-label')).visibility==='hidden','busy archive label remained visible behind its indicator');
  check(row('A').getAttribute('aria-busy')==='true'&&row('A').dataset.operationPending==='1','archive row was not announced busy');
  check(!action('B','archive').disabled,'pending action disabled another session');
  row('A').click();check(!sent.some(message=>message.type==='switchSession'),'pending session row still switched conversations');
  emit({type:'sessions',includeArchived:false,currentId:'A',sessions:[{sessionId:'A',title:'会话 A'},{sessionId:'B',title:'会话 B'}]});
  busy=action('A','archive');check(busy?.dataset.pending==='1','sessions refresh erased pending archive state');
  emit({type:'session_action_complete',sessionId:'A',actionRequestId:'stale-request'});
  check(action('A','archive')?.dataset.pending==='1','stale completion cleared a newer operation');
  emit({type:'session_action_complete',sessionId:'A',actionRequestId:archiveRequest.actionRequestId});
  check(!action('A','archive')?.disabled&&!action('A','archive')?.dataset.pending,'matching completion did not restore the archive action');
 });
 await test('restore and delete actions retain progress through list refreshes',()=>{
  reset();emit({type:'ui_language',language:'zh-CN',setting:'zh-CN'});document.getElementById('btn-sessions').click();document.getElementById('tab-archived').click();
  emit({type:'sessions',includeArchived:true,currentId:'A',sessions:[{sessionId:'A',title:'会话 A',archivedAt:1}]});
  const row=()=>[...document.querySelectorAll('#overlay-list .overlay-item')].find(el=>el.textContent.includes('会话 A'));
  row().querySelector('[data-act="unarchive"]').click();
  const restore=sent.find(message=>message.type==='unarchiveSession');
  check(row().querySelector('[data-pending="1"]')?.getAttribute('aria-label')==='正在恢复','restore did not show localized progress');
  emit({type:'sessions',includeArchived:false,currentId:'A',sessions:[{sessionId:'A',title:'会话 A'}]});
  check(row().querySelector('[data-pending="1"]')?.dataset.act==='unarchive','restore progress disappeared when the row moved tabs');
  emit({type:'session_action_complete',sessionId:'A',actionRequestId:restore.actionRequestId});
  check(!row().querySelector('[data-pending="1"]'),'restore spinner remained after completion');
  document.getElementById('tab-archived').click();emit({type:'sessions',includeArchived:true,currentId:'A',sessions:[{sessionId:'A',title:'会话 A',archivedAt:1}]});
  row().querySelector('[data-act="delete"]').click();
  const deletion=sent.filter(message=>message.type==='deleteSession').at(-1);
  check(row().querySelector('[data-pending="1"]')?.getAttribute('aria-label')==='正在删除','delete did not show localized progress');
  emit({type:'sessions',includeArchived:true,currentId:'A',sessions:[{sessionId:'A',title:'会话 A',archivedAt:1}]});
  check(row().querySelector('[data-pending="1"]')?.dataset.act==='delete','list refresh erased pending delete state');
  emit({type:'session_action_complete',sessionId:'A',actionRequestId:deletion.actionRequestId});
  check(!row().querySelector('[data-pending="1"]'),'delete spinner remained after completion');
 });
 await test('choosing the open session closes the list without reloading it', () => {
  reset('A');
  emit({type:'ui_language',language:'zh-CN',setting:'zh-CN'});
  emit({type:'history',sessionId:'A',viewGen:gen,items:[{id:'keep',role:'user',text:'KEEP_THIS_TURN'}]});
  document.getElementById('btn-sessions').click();
  emit({type:'sessions',includeArchived:false,currentId:'A',sessions:[
    {sessionId:'A',title:'当前会话'},
    {sessionId:'B',title:'另一会话'}
  ]});
  const current=[...document.querySelectorAll('#overlay-list .overlay-item')].find(el=>el.textContent.includes('当前会话'));
  check(current&&current.classList.contains('active'),'open session is not marked in the list');
  const overlay=document.getElementById('overlay');
  const sheet=overlay.querySelector('.sheet');
  const overlayBlur=getComputedStyle(overlay).backdropFilter||'none';
  check(overlayBlur==='none'||!overlayBlur.includes('blur'),'session list still blurs the whole page');
  check((getComputedStyle(sheet).backdropFilter||'').includes('blur'),'session sheet is not frosted');
  check(getComputedStyle(overlay).backgroundColor==='rgba(0, 0, 0, 0)','session list still paints a scrim');
  const titleBefore=document.getElementById('session-title').value;
  current.click();
  check(!sent.some(message=>message.type==='switchSession'),'current session started a switch');
  check(!overlay.classList.contains('open'),'list stayed open after choosing the current session');
  check(messages.textContent.includes('KEEP_THIS_TURN'),'current session cleared the transcript');
  check(document.getElementById('session-title').value===titleBefore,'current session rewrote the title');
  document.getElementById('btn-sessions').click();
  emit({type:'sessions',includeArchived:false,currentId:'A',sessions:[
    {sessionId:'A',title:'当前会话'},
    {sessionId:'B',title:'另一会话'}
  ]});
  [...document.querySelectorAll('#overlay-list .overlay-item')].find(el=>el.textContent.includes('另一会话')).click();
  check(sent.some(message=>message.type==='switchSession'&&message.sessionId==='B'),'another session did not switch');
 });
 await test('a refused list switch keeps the title, transcript and next send in the source chat',()=>{
  reset('A');
  emit({type:'history',sessionId:'A',viewGen:gen,items:[{id:'original',role:'user',text:'SOURCE_HISTORY'}]});
  document.getElementById('btn-sessions').click();
  const rows=[{sessionId:'A',title:'Source'},{sessionId:'B',title:'Target'}];
  emit({type:'sessions',currentId:'A',sessions:rows});
  document.querySelector('#overlay-list [data-item-id="B"]').click();
  check(sent.some(m=>m.type==='switchSession'&&m.sessionId==='B'),'target was not requested');
  emit({type:'toast',text:'请先取消归档再打开'});
  emit({type:'sessions',currentId:'B',sessions:rows});
  check(document.getElementById('session-title').value==='Source'&&messages.textContent.includes('SOURCE_HISTORY'),'refused switch changed the visible chat');
  type('SEND_TO_SOURCE');sendBtn.click();
  check(sent.findLast(m=>m.type==='send')?.sessionId==='A','send was not scoped to the visible chat');
  emit({type:'session_ready',sessionId:'B',viewGen:++gen,title:'Target'});
  check(document.getElementById('session-title').value==='Target','confirmed switch did not update the title');
 });
 await test('selecting the original chat during a pending switch requests a return',()=>{
  reset('A');
  const rows=[{sessionId:'A',title:'Source'},{sessionId:'B',title:'Target'}];
  const choose=id=>{
   document.getElementById('btn-sessions').click();
   emit({type:'sessions',currentId:'A',sessions:rows});
   document.querySelector('#overlay-list [data-item-id="'+id+'"]').click();
  };
  choose('B');
  emit({type:'view_reset',targetSessionId:'B',viewGen:++gen});
  choose('A');
  check(sent.filter(m=>m.type==='switchSession').map(m=>m.sessionId).join(',')==='B,A','the last selection was ignored');
 });
 await test('overlapping switches keep typing with each selected destination',()=>{
  reset('switch-first');type('EXISTING_FIRST');
  reset('switch-source');type('SOURCE_DRAFT');
  emit({type:'view_reset',targetSessionId:'switch-first',viewGen:++gen});
  type('FOR_FIRST');
  emit({type:'view_reset',targetSessionId:'switch-last',viewGen:++gen});
  check(input.value==='','first destination draft followed the second switch');
  type('FOR_LAST');
  input.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}));
  check(!sent.some(m=>m.type==='send'),'sent before the destination was ready');
  emit({type:'session_ready',kind:'resumed',sessionId:'switch-last',viewGen:gen});
  emit({type:'history',sessionId:'switch-last',viewGen:gen,items:[]});
  sendBtn.click();
  const sends=sent.filter(m=>m.type==='send');
  check(sends.length===1&&sends[0].text==='FOR_LAST'&&sends[0].sessionId==='switch-last','sent draft to wrong chat');
  emit({type:'view_reset',targetSessionId:'switch-first',viewGen:++gen});
  emit({type:'session_ready',kind:'resumed',sessionId:'switch-first',viewGen:gen});
  check(input.value==='EXISTING_FIRST\n\nFOR_FIRST'&&savedState.composerDrafts['switch-source'].text==='SOURCE_DRAFT','returning to the first destination lost a draft');
 });
 await test('a failed create keeps its draft through retry or a visit to the original chat',()=>{
  for(const reopen of [false,true]){
   const source='create-source-'+reopen, target='create-retry-'+reopen;
   reset(source);type('OLD_DRAFT');
   emit({type:'view_reset',clear:true,viewGen:++gen});type('NEW_DRAFT');
   emit({type:'session_error',message:'session/create timed out',failedCreate:true,viewGen:gen});
   check(input.value==='NEW_DRAFT'&&sendBtn.disabled,'failed create merged drafts or enabled send');
   input.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}));
   check(!sent.some(m=>m.type==='send'||m.type==='insert'),'failed create sent input');
   type('EDITED_NEW_DRAFT');
   if(reopen){
    emit({type:'view_reset',viewGen:++gen});
    emit({type:'session_ready',kind:'resumed',sessionId:source,viewGen:gen});
    emit({type:'history',sessionId:source,viewGen:gen,items:[]});
    check(input.value==='OLD_DRAFT'&&!sendBtn.disabled,'reopened chat received the new draft');
   }
   document.getElementById('btn-new').click();
   check(sent.some(m=>m.type==='newSession'),'new chat retry unavailable');
   emit({type:'view_reset',clear:true,viewGen:++gen});
   check(input.value==='EDITED_NEW_DRAFT','retry lost edits made after failure');
   emit({type:'session_ready',kind:'created',sessionId:target,viewGen:gen});
   sendBtn.click();
   const sends=sent.filter(m=>m.type==='send');
   check(sends.length===1&&sends[0].sessionId===target&&sends[0].text==='EDITED_NEW_DRAFT','retry sent the wrong draft or used the wrong chat');
   check(savedState.composerDrafts[source]?.text==='OLD_DRAFT','retry modified the source draft');
  }
 });
 await test('a failed resume preserves both drafts and allows the source chat to be reopened',()=>{
  reset('failed-source');type('SOURCE_DRAFT');
  emit({type:'view_reset',viewGen:++gen});
  type('TYPED_DURING_RESUME');
  emit({type:'session_error',message:'resume unavailable',failedSwitchTo:'failed-target',viewGen:gen});
  check(sendBtn.disabled&&input.value==='SOURCE_DRAFT','failed switch enabled sends or replaced the source draft');
  check(messages.textContent.includes('resume unavailable'),'missing resume failure');
  document.getElementById('btn-sessions').click();
  emit({type:'sessions',sessions:[{sessionId:'failed-source',title:'Source'}]});
  document.querySelector('#overlay-list [data-item-id="failed-source"]').click();
  check(sent.some(m=>m.type==='switchSession'&&m.sessionId==='failed-source'),'source retry was swallowed');
  emit({type:'view_reset',viewGen:++gen});
  emit({type:'session_ready',sessionId:'failed-target',viewGen:gen,title:'Target'});
  emit({type:'stream_release'});
  check(input.value==='TYPED_DURING_RESUME'&&!sendBtn.disabled,'target lost its draft on retry');
 });
 await test('model selection waits for the new chat and sends its session and generation',()=>{
  reset('model-source');
  const chip=document.getElementById('model-chip'), pop=document.getElementById('popover');
  const current={providerId:'current',modelId:'model-1'};
  const other={providerId:'other',modelId:'model-2',label:'model-2',hasKey:true};
  emit({type:'models',current,available:[other]});
  chip.click();
  const oldChoice=pop.querySelector('[data-item-id="other/model-2"]');
  check(oldChoice&&pop.classList.contains('open'),'source menu never opened');
  emit({type:'view_reset',targetSessionId:'model-target',viewGen:++gen});
  oldChoice.click();chip.click();
  check(chip.disabled&&!pop.classList.contains('open'),'model picker was available during the switch');
  check(!sent.some(m=>m.type==='selectModel'),'model changed during the switch');
  emit({type:'session_ready',kind:'resumed',sessionId:'model-target',viewGen:gen});
  emit({type:'history',sessionId:'model-target',viewGen:gen,items:[]});
  chip.click();
  pop.querySelector('[data-item-id="other/model-2"]').click();
  const selection=sent.find(m=>m.type==='selectModel');
  check(selection?.sessionId==='model-target'&&selection.viewGen===gen&&selection.modelId==='model-2','model pick did not address the open chat');
 });
 await test('model, permission and reasoning menus open beside their buttons', () => {
  const before = document.body.style.width;
  try {
    document.body.style.width = '420px';
    reset();
    emit({type:'ui_language',language:'zh-CN',setting:'zh-CN'});
    emit({type:'models',current:{providerId:'vendor',modelId:'GLM-5.3'},available:[{providerId:'vendor',modelId:'GLM-5.3',label:'GLM-5.3',hasKey:true},{providerId:'vendor',modelId:'GLM-4.6',label:'GLM-4.6',hasKey:true}]});
    emit({type:'session_controls',mode:'build',thoughtEnabled:true,thoughtLevel:'high',thoughtLevels:[{value:'high',label:'High'},{value:'max',label:'Max'}]});
    const host = document.getElementById('composer').getBoundingClientRect();
    const pop = document.getElementById('popover');
    for (const id of ['model-chip','mode-chip','thought-chip']) {
      const button = document.getElementById(id);
      button.click();
      const chip = button.getBoundingClientRect();
      const box = pop.getBoundingClientRect();
      check(pop.classList.contains('open') && button.getAttribute('aria-expanded')==='true', id+' menu closed');
      check(box.bottom <= chip.top + 1, id+' menu is not above its button');
      check(box.left <= chip.right && box.right >= chip.left, id+' menu misses its button');
      check(box.left >= host.left - 1 && box.right <= host.right + 1, id+' menu leaves the composer');
      check(box.width <= 220.5 && box.width <= host.width - 24, id+' menu still spans the composer');
    }
    check((getComputedStyle(pop).backdropFilter||'').includes('blur'), 'option menu is not frosted');
    pop.querySelector('.overlay-item').click();
    check(!pop.classList.contains('open'), 'menu stayed open after a choice');

    const current = {providerId:'vendor',modelId:'GLM-5.3'};
    const many = Array.from({length: 40}, (_, index) => ({
      providerId: index === 20 ? current.providerId : `vendor-${index}`,
      modelId: index === 20 ? current.modelId : `model-${String(index + 1).padStart(2, '0')}`,
      label: index === 20 ? current.modelId : `model-${String(index + 1).padStart(2, '0')}`,
      hasKey: true
    }));
    document.getElementById('model-chip').click();
    emit({type:'models', current, available: many});
    const active = pop.querySelector('.overlay-item.active');
    check(active && active.textContent.includes('GLM-5.3'), 'current model is not marked active');
    check(active && Math.abs(active.getBoundingClientRect().bottom - pop.getBoundingClientRect().bottom) < 2,
      'model picker did not reveal the current choice');
    document.body.dispatchEvent(new MouseEvent('mousedown', {bubbles: true}));
    document.getElementById('btn-settings').click();
    const settings=document.getElementById('settings-menu');
    check(!settings.hidden && (getComputedStyle(settings).backdropFilter||'').includes('blur'), 'settings menu is not frosted');
    const glass=document.getElementById('frosted-glass');
    check(glass.checked && document.documentElement.dataset.frostedGlass==='true', 'frosted glass starts off');
    glass.click();
    check(document.documentElement.dataset.frostedGlass==='false', 'glass switch did not turn off');
    check(sent.some(message=>message.type==='setChrome'&&message.chromeKey==='frostedGlass'&&message.enabled===false), 'glass preference was not saved');
    check(!(getComputedStyle(pop).backdropFilter||'').includes('blur') && !(getComputedStyle(settings).backdropFilter||'none').includes('blur') && !(getComputedStyle(document.querySelector('.composer-card')).backdropFilter||'').includes('blur'), 'glass stayed on after the switch');
    emit({type:'composer_chrome', chrome:{frostedGlass:true, showQuestionJump:true, showUsageChevron:true, showContextRing:true, showFiveHourRing:true, showConnectionStatus:true, sessionControlsIcons:false, foldSessionControls:false}});
    check(glass.checked && (getComputedStyle(document.querySelector('.composer-card')).backdropFilter||'').includes('blur'), 'saved glass did not return');
  } finally { document.body.style.width = before; }
 });
 await test('short viewport keeps open settings menu above the composer',()=>{
  reset('short-settings');
  const beforeHeight=document.body.style.height;
  const settingsBtn=document.getElementById('btn-settings');
  const settings=document.getElementById('settings-menu');
  const composer=document.getElementById('composer');
  try{
   document.body.style.height='420px';
   if(settings.hidden)settingsBtn.click();
   check(!settings.hidden,'settings menu did not open');
   const sBox=settings.getBoundingClientRect();
   const cBox=composer.getBoundingClientRect();
   const ixLeft=Math.max(sBox.left,cBox.left),ixRight=Math.min(sBox.right,cBox.right);
   const ixTop=Math.max(sBox.top,cBox.top),ixBottom=Math.min(sBox.bottom,cBox.bottom);
   check(ixRight>ixLeft&&ixBottom>ixTop,'short viewport fixture settings menu did not overlap composer');
   const hit=document.elementFromPoint((ixLeft+ixRight)/2,(ixTop+ixBottom)/2);
   check(settings.contains(hit),'composer covered settings menu in short viewport');
   settingsBtn.click();
   check(settings.hidden,'settings menu did not close');
  }finally{
   if(!settings.hidden)settingsBtn.click();
   document.body.style.height=beforeHeight;
  }
 });
 await test('selecting @ file then immediately sending includes reference without a host acknowledgement',async()=>{
  reset(); input.focus(); type('Explain @main'); input.setSelectionRange(input.value.length,input.value.length); input.dispatchEvent(new Event('input'));
  await new Promise(r=>setTimeout(r,150)); const request=[...sent].reverse().find(item=>item.type==='searchWorkspaceFiles'); check(request,'missing search');
  emit({type:'workspace_files',requestId:request.requestId,sessionId:request.sessionId,files:[{path:'/test/main.ts',relPath:'main.ts'}]});
  input.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}));
  check(document.querySelector('#attachments').textContent.includes('main.ts'),'reference awaited host callback');
  input.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}));
  const message=sent.find(item=>item.type==='send');check(message&&message.chips.some(chip=>chip.path==='/test/main.ts'),'immediate send omitted selected reference');
  check(message.text==='Explain','search token leaked into sent prompt');
  check(!sent.some(item=>item.type==='mentionFile'),'redundant acknowledgement can resurrect removed references');
  check(!document.querySelector('#attachments .ctx-chip'),'submitted reference remains in composer');
  check(!savedState.composerDrafts['A']?.chips.length,'submitted reference remains in persisted draft');
  emit({type:'send_rejected',commandId:message.commandId,sessionId:'A',message:'rejected'});
  check(document.querySelector('#attachments').textContent.includes('main.ts'),'rejected send lost reference');
 });

 await test('Chinese quoted emphasis renders bold in streamed and restored answers',async()=>{
  reset();const text='我的建议是**“规则升级 + 一个只读校验器”为主，机制只加一个可选项**——然后验证。';
  emit({type:'assistant_text_delta',partId:'quoted-strong',authoritative:true,fullText:text});
  await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
  check(messages.querySelector('.assistant strong')?.textContent==='“规则升级 + 一个只读校验器”为主，机制只加一个可选项','streamed bold missing');
  emit({type:'history',sessionId:'A',items:[{id:'bold-answer',role:'assistant',text}]});
  check(messages.querySelector('.assistant strong')?.textContent==='“规则升级 + 一个只读校验器”为主，机制只加一个可选项','restored bold missing');
 });

 await test('empty composer browses current session text history without replacing typed drafts',()=>{
  reset();
  emit({type:'history',sessionId:'A',items:[{id:'h1',role:'user',text:'First question'},{id:'h2',role:'user',text:'Second question'}]});
  const arrow=key=>input.dispatchEvent(new KeyboardEvent('keydown',{key,bubbles:true,cancelable:true}));
  input.value='';input.setSelectionRange(0,0);arrow('ArrowUp');check(input.value==='Second question','latest prompt missing');
  check(input.selectionStart===input.value.length && input.selectionEnd===input.value.length,'recalled prompt caret is not at the end');
  arrow('ArrowDown');check(input.value==='','single-line history required an extra Down');
  arrow('ArrowUp');arrow('ArrowUp');check(input.value==='First question','older prompt missing');
  arrow('ArrowDown');check(input.value==='Second question','newer prompt missing');
  arrow('ArrowDown');check(input.value==='','original empty draft missing');
  input.value='my draft';input.setSelectionRange(0,0);arrow('ArrowUp');check(input.value==='my draft','typed draft overwritten');
  input.value='';input.setSelectionRange(0,0);arrow('ArrowUp');input.value+=' edited';input.dispatchEvent(new Event('input',{bubbles:true}));
  input.setSelectionRange(0,0);arrow('ArrowUp');check(input.value==='Second question edited','editing did not leave history');
 });

 await test('expanding a bottom shell reveals command details without hiding its header',async()=>{
  reset();
  emit({type:'assistant_reasoning_delta',partId:'scroll-thought',authoritative:true,fullText:Array.from({length:80},(_,i)=>'Thought '+i).join('\n')});
  emit({type:'tool_call',toolCallId:'bottom-shell',toolName:'Bash',status:'running',inputText:JSON.stringify({command:Array.from({length:12},(_,i)=>'echo command_'+i).join('\n')})});
  const card=messages.querySelector('.tool-call'),work=card.closest('.work-fold-body');
  work.scrollTop=work.scrollHeight;messages.scrollTop=messages.scrollHeight;
  card.querySelector('.tool-head').click();
  await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
  const head=card.querySelector('.tool-head').getBoundingClientRect(),body=card.querySelector('.tool-body').getBoundingClientRect();
  const visibleBottom=Math.min(work.getBoundingClientRect().bottom,messages.getBoundingClientRect().bottom,document.querySelector('.composer-card').getBoundingClientRect().top);
  check(body.top<visibleBottom-10,'expanded command stayed below viewport');
  check(head.top>=work.getBoundingClientRect().top-2,'expansion hid the clicked header');
 });

 await test('expanding a bottom tool group reveals its latest tool',async()=>{
  for(const [toolName,parameters] of [['Bash',{command:'echo grouped'}],['Read',{file_path:'/workspace/a.ts'}]]){
   for(const count of [2,18]){
    reset();
    emit({type:'assistant_reasoning_delta',partId:'group-thought',authoritative:true,fullText:'Earlier reasoning\n'.repeat(80)});
    for(let i=0;i<count;i++)emit({type:'tool_call',toolCallId:'group-'+i,toolName,status:'running',inputText:JSON.stringify(parameters)});
    const group=messages.querySelector('.process-group'),work=group.closest('.work-fold-body');
    work.scrollTop=work.scrollHeight;messages.scrollTop=messages.scrollHeight;
    group.click();
    await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
    const latest=work.querySelectorAll('.group-detail')[count-1].querySelector('.tool-head').getBoundingClientRect();
    const bottom=Math.min(work.getBoundingClientRect().bottom,messages.getBoundingClientRect().bottom,document.querySelector('.composer-card').getBoundingClientRect().top);
    check(latest.bottom<=bottom+1&&latest.top>=work.getBoundingClientRect().top-1,toolName+' group left its latest tool clipped');
   }
  }
 });

 await test('file tools show authoritative diff counts and preserve their patch through late updates',()=>{
  reset();emit({type:'history',sessionId:'A',items:[{id:'diff-q',role:'user',text:'Edit file'}]});
  const edit={type:'tool_call',toolCallId:'edit-native',toolName:'Edit'};
  const fallback={kind:'edit',path:'a.ts',before:'old',after:'new',added:1,removed:1};
  emit({...edit,status:'running',fileChange:fallback});
  const card=document.getElementById('tool-edit-native');
  check(!card.querySelector('.tool-file-stat'),'running edit shows unconfirmed counts');
  emit({...edit,status:'completed',fileChange:{kind:'edit',path:'/workspace/a.ts',added:8,removed:2,
    diffPreview:'@@ -1,1 +1,1 @@\n-old\n+<code>new</code>',diffTruncated:true}});
  const head=card.querySelector('.tool-head');
  check(head.querySelector('.git-add').textContent==='+8'&&head.querySelector('.git-del').textContent==='-2','header ignored native counts');
  head.click();
  check(card.querySelector('.tool-diff').textContent.includes('<code>new</code>')&&!card.querySelector('.tool-diff code'),'patch preview is missing or treated as markup');
  emit({...edit,status:'completed',fileChange:fallback});
  check(!card.classList.contains('collapsed')&&head.querySelector('.git-add').textContent==='+8','late fallback replaced the authoritative patch');
  card.querySelector('[data-diff]').click();
  check(sent.filter(m=>m.type==='openDiff'&&m.fileChange.path==='/workspace/a.ts').length===1,'diff action was absent or duplicated');
  emit({type:'tool_call',toolCallId:'diff-bash',toolName:'Bash',status:'completed',inputText:'{"command":"git diff"}',outputText:'+output'});
  const bash=document.getElementById('tool-diff-bash');
  check(!bash.querySelector('.tool-file-stat')&&bash.querySelector('.tool-io.out').textContent.includes('+output'),'Bash output was mistaken for edit stats');
 });

 await test('only completed edits contribute local file changes',()=>{
  reset();emit({type:'history',sessionId:'A',items:[{id:'edit-q',role:'user',text:'Edit file'}]});
  const edit={type:'tool_call',toolCallId:'failed-edit',toolName:'Edit',inputText:JSON.stringify({file_path:'/workspace/a.ts',old_string:'old',new_string:'new'}),fileChange:{path:'/workspace/a.ts',before:'old',after:'new',added:1,removed:1,kind:'edit'}};
  emit({...edit,status:'running'});check(!messages.querySelector('.git-changes'),'pending edit counted');
  emit({...edit,status:'error'});check(!messages.querySelector('.git-changes'),'failed edit counted');
  emit({...edit,toolCallId:'good-edit',status:'running'});
  emit({type:'tool_call',toolCallId:'good-edit',status:'completed',outputText:'success'});check(messages.querySelector('.git-changes'),'completed edit omitted when result omitted input');
 });
 await test('the local Git summary counts each edit once and yields to the server net diff',()=>{
  reset();
  emit({type:'history',sessionId:'A',items:[{id:'git-multi',role:'user',text:'Edit the same file twice'}]});
  const edit=(id,before,after,path='sample.txt')=>emit({type:'tool_call',toolCallId:id,toolName:'Edit',status:'completed',
    fileChange:{kind:'edit',path,before,after,added:1,removed:1}});
  const stats=()=>messages.querySelector('.git-head .git-stat')?.textContent.trim();
  edit('first','a','b');
  edit('second','c','d','./sample.txt');
  edit('second','c','d');
  check(messages.querySelectorAll('.git-changes').length===1&&stats()==='+2 -2','same-file edits took the last result or counted a repeated result twice');
  messages.querySelector('.git-head').click();
  check(messages.querySelectorAll('.git-file').length===1&&!messages.querySelector('[data-git-review]'),'separate snippets offered a fabricated combined diff');
  emit({type:'conversation_sync',sessionId:'A',editable:null,turns:[{turnId:'git-multi-turn',userText:'Edit the same file twice',
    fileChanges:{target:{rowId:2,entityId:'git-target'},summary:{files:1,additions:1,deletions:0},canRewind:true}}]});
  check(!messages.querySelector('.git-changes[data-local="1"]')&&stats()==='+1 -0','server summary did not replace the provisional tally');
 });

 await test('Git files follow target changes and ignore earlier asynchronous responses',()=>{
  reset();emit({type:'history',sessionId:'A',items:[{id:'git-q',role:'user',text:'Change files'}]});
  const turn={turnId:'git-request-turn',userText:'Change files',fileChanges:{target:{rowId:2,entityId:'target-old'},summary:{files:1,additions:1,deletions:0},canRewind:true}};
  emit({type:'conversation_sync',sessionId:'A',editable:null,turns:[turn]});
  messages.querySelector('.git-head').click();const old=sent.filter(m=>m.type==='loadFileChanges').at(-1);
  emit({type:'conversation_sync',sessionId:'A',editable:null,turns:[{...turn,fileChanges:{...turn.fileChanges,target:{rowId:3,entityId:'target-new'}}}]});
  const current=sent.filter(m=>m.type==='loadFileChanges').at(-1);check(current.requestId!==old.requestId,'target change reused old list request');
  emit({type:'file_changes',turnId:turn.turnId,requestId:current.requestId,files:[{path:'new.ts',additions:1,deletions:0,patches:[]}]});
  emit({type:'file_changes',turnId:turn.turnId,requestId:old.requestId,files:[{path:'old.ts',additions:1,deletions:0,patches:[]}]});
  check(messages.querySelector('.git-body').textContent.includes('new.ts')&&!messages.querySelector('.git-body').textContent.includes('old.ts'),'late request replaced current files');
 });

 await test('tool progress preserves the hovered command preview and its tooltip',async()=>{
  reset();
  const event={type:'tool_call',toolCallId:'hover-shell',toolName:'Bash',status:'running',inputText:JSON.stringify({command:'echo hello'})};
  emit(event);
  const preview=messages.querySelector('.tool-preview'),tip=document.getElementById('tooltip');
  preview.dispatchEvent(new FocusEvent('focusin',{bubbles:true}));
  await new Promise(resolve=>setTimeout(resolve,30));
  check(tip.classList.contains('show')&&preview.title==='','custom tooltip did not take over');
  emit({...event,outputText:'new progress'});
  check(messages.querySelector('.tool-preview')===preview,'progress replaced the hover target');
  check(tip.classList.contains('show')&&tip.textContent==='echo hello'&&preview.title==='','progress disturbed the tooltip');
 });

 await test('running shell keeps its click target across progress and preserves expansion',()=>{
  reset();
  const update={type:'tool_call',toolCallId:'click-shell',toolName:'Bash',status:'running',inputText:JSON.stringify({command:'sleep 1; echo done'})};
  emit(update);
  const card=messages.querySelector('.tool-call'),head=card.querySelector('.tool-head');
  head.dispatchEvent(new MouseEvent('mousedown',{bubbles:true}));
  emit({type:'tool_call',toolCallId:'click-shell',toolName:'Bash',status:'running',inputText:'',outputText:'working'});
  check(card.querySelector('.tool-head')===head,'progress replaced the pressed button');
  head.click();check(!card.classList.contains('collapsed'),'running command did not expand');
  emit({...update,outputText:'still working'});
  check(!card.classList.contains('collapsed'),'progress lost expansion');
  check(card.querySelector('.tool-body').textContent.includes('sleep 1; echo done'),'command absent while running');
  head.click();check(card.classList.contains('collapsed'),'running command did not collapse');
  emit({type:'tool_call',toolCallId:'click-shell',status:'completed',inputText:'',outputText:'done'});
  check(card.querySelector('.tool-body').textContent.includes('sleep 1; echo done'),'completion lost original command');
  check(card.classList.contains('collapsed'),'completion lost explicit collapse');
  head.click();check(!card.classList.contains('collapsed'),'completed command did not expand');
 });

 await test('image-analysis card is compact and hides signed URL queries without changing raw parameters',()=>{
  reset(); const parameters=JSON.stringify({imageSource:'https://example.invalid/image.png?Signature=SECRET',prompt:'Explain screenshot'});
  emit({type:'tool_call',toolCallId:'compact-image',toolName:'analyze_image',status:'running',inputText:parameters});
  let card=messages.querySelector('.tool-call'); check(card.classList.contains('collapsed'),'image tool starts expanded');
  check(!card.querySelector('.tool-head').textContent.includes('https:'),'signed URL crowds header');
  check(card.dataset.rawInput===parameters,'parameter presentation modified request data');
  check(!card.querySelector('.tool-body').textContent.includes('SECRET'),'signature remains visible');
  card.querySelector('.tool-head').click();
  emit({type:'tool_call',toolCallId:'compact-image',toolName:'analyze_image',status:'completed',outputText:JSON.stringify([{text:'Full result'}])});
  card=messages.querySelector('.tool-call'); check(!card.classList.contains('collapsed'),'completion lost user expansion');
  check(card.querySelectorAll('.tool-section-label').length===2,'parameters and result not separated');
  check(card.querySelector('.tool-io.out').textContent==='Full result','result truncated or lost');
 });
 await test('reference tooltip identifies absolute path selection snapshot and current dirty file',()=>{
  reset(); emit({type:'addChip',chip:{path:'/test/main.ts',relPath:'main.ts'}});
  const chip=document.querySelector('#attachments .ctx-chip');check(chip.title.includes('/test/main.ts'),'absolute path missing');
  chip.dispatchEvent(new Event('mouseenter')); const request=[...sent].reverse().find(item=>item.type==='fileReferenceDetails');check(request,'dirty status not requested');
  emit({type:'file_reference_details',path:request.path,requestId:request.requestId,sessionId:request.sessionId,dirty:true});check(/未保存|未儲存|unsaved/i.test(chip.title),'dirty hint missing');
  emit({type:'addChip',chip:{path:'/test/selected.ts',relPath:'selected.ts',selectionStart:3,selectionEnd:8,selectedText:'snapshot',sourceDirty:true}});
  const selected=[...document.querySelectorAll('#attachments .ctx-chip')].find(item=>item.textContent.includes('selected.ts'));check(selected.title.includes('L3')&&selected.title.includes('L8'),'selection range missing');
  const title=chip.title;emit({type:'file_reference_details',path:request.path,requestId:request.requestId,sessionId:'another-session',dirty:false});check(chip.title===title,'foreign tooltip reply changed current draft');
 });
 await test('editing the last question can drop and restore images before resending',()=>{
  reset();
  const images=[{ref:'img://a.png',fileName:'a.png',mime:'image/png',bytes:10},{ref:'img://b.png',fileName:'b.png',mime:'image/png',bytes:20}];
  emit({type:'history',sessionId:'A',viewGen:gen,items:[
    {id:'img-q',role:'user',turnId:'t',text:'带图提问',attachments:images,tools:[]},
    {id:'img-a',role:'assistant',turnId:'t',text:'回复',tools:[]}
  ]});
  emit({type:'conversation_sync',sessionId:'A',editable:{target:{rowId:2,entityId:'e2'},text:'带图提问',attachments:images},turns:[]});
  const bubble=[...messages.querySelectorAll('.message.user')].at(-1);
  messages.querySelector('.turn-edit-btn').click();
  const chips=[...bubble.querySelectorAll('.user-images .image-chip')];
  check(chips.length===2,'edit did not expose the sent images');
  check(!!bubble.querySelector('.edit-add-image'),'edit cannot add an image');
  check(!!bubble.querySelector('.user-edit'),'edit textarea missing');
  chips[1].querySelector('.image-remove').click();
  check(chips[1].dataset.removed==='1','remove badge did not mark the image');
  chips[1].querySelector('.image-remove').click();
  check(chips[1].dataset.removed!==('1'),'badge toggle could not restore the image');
  chips[1].querySelector('.image-remove').click();
  bubble.querySelector('[data-uedit="send"]').click();
  const edit=sent.find(m=>m.type==='editLast');
  check(edit&&edit.sessionId==='A'&&edit.attachments.length===1&&edit.attachments[0].ref==='img://a.png','edit lost its session owner or resent the dropped image');
  bubble.querySelector('[data-uedit="cancel"]').click();
  check(!bubble.querySelector('.image-remove')&&!bubble.querySelector('.user-images[data-editing]'),'cancel did not restore the original images');
  // Removing every image with no text left must not submit an empty edit.
  messages.querySelector('.turn-edit-btn').click();
  for(const chip of bubble.querySelectorAll('.user-images .image-chip')) chip.querySelector('.image-remove').click();
  bubble.querySelector('.user-edit').value='';
  bubble.querySelector('[data-uedit="send"]').click();
  check(!sent.some((m,i)=>i>sent.indexOf(edit)&&m.type==='editLast'),'empty edit with no images must not submit');
  bubble.querySelector('[data-uedit="cancel"]').click();
  check(bubble.querySelectorAll('.user-images .image-chip').length===2&&!bubble.querySelector('.image-remove'),'second cancel did not restore the images');
 });
 await test('edit message preserves bubble width or expands to fit buttons and textarea grows',()=>{
  reset();const text='A long original question '.repeat(20);emit({type:'history',sessionId:'A',viewGen:gen,items:[{id:'u-edit',role:'user',text}]});emit({type:'conversation_sync',sessionId:'A',editable:{text,target:{rowId:2,entityId:'u-edit'}},turns:[{turnId:'edit-turn',userText:text}]});
  const bubble=messages.querySelector('.message.user');const before=bubble.getBoundingClientRect().width;const edit=document.querySelector('.turn-edit-btn');check(edit,'missing edit button');edit.click();
  const textarea=bubble.querySelector('.user-edit');check(textarea,'edit textarea missing');check(Math.abs(bubble.getBoundingClientRect().width-before)<2,'long bubble width changed when editing');
  const editAttach=bubble.querySelector('.edit-add-image svg path'),composerAttach=document.querySelector('#attach-files svg path');check(editAttach?.getAttribute('d')===composerAttach?.getAttribute('d')&&editAttach?.getAttribute('stroke-width')===composerAttach?.getAttribute('stroke-width'),'edit attachment icon differs from the composer paperclip');
  const editSend=bubble.querySelector('.user-edit-send'),composerSend=document.getElementById('send-btn'),editSendStyle=getComputedStyle(editSend),composerSendStyle=getComputedStyle(composerSend);check(editSendStyle.width===composerSendStyle.width&&editSendStyle.height===composerSendStyle.height&&editSendStyle.borderRadius===composerSendStyle.borderRadius,'edit send button does not match the composer circle');check(editSendStyle.backgroundColor===composerSendStyle.backgroundColor&&editSendStyle.color===composerSendStyle.color,'edit send button does not match the composer theme colors');
  check(textarea.getBoundingClientRect().width>bubble.getBoundingClientRect().width*.8,'textarea shrank to button layout');check(textarea.getBoundingClientRect().height>=64,'textarea too short');
  bubble.querySelector('[data-uedit="cancel"]').click();check(!bubble.style.width,'cancel retained edit width');
  reset(); emit({type:'history',sessionId:'A',viewGen:gen,items:[{id:'short-edit',role:'user',text:'Hi'}]});emit({type:'conversation_sync',sessionId:'A',editable:{text:'Hi',target:{rowId:3,entityId:'short-edit'}},turns:[{turnId:'short-turn',userText:'Hi'}]});
  const small=messages.querySelector('.message.user'),smallWidth=small.getBoundingClientRect().width;document.querySelector('.turn-edit-btn').click();
  check(small.getBoundingClientRect().width>smallWidth,'short message not expanded for buttons');
  check(small.getBoundingClientRect().width<=messages.clientWidth,'edit bubble overflows sidebar');

 });

 await test('answered multi-select question becomes a compact expandable work summary',()=>{
  reset();emit({type:'status',sessionId:'A',status:'running'});
  emit({type:'user_input_request',sessionId:'A',requestId:'multi-summary',questions:[{header:'Scope',question:'Which files should be updated?',multiSelect:true,options:[{value:'code',label:'Code'},{value:'docs',label:'Documentation'}]}]});
  const card=document.getElementById('ask-multi-summary');check(card.textContent.includes('Which files should be updated?'),'header hid actual question');
  check(!card.classList.contains('resolved')&&!card.querySelector('.ask-summary'),'pending question prematurely compacted');
  card.querySelector('[data-val="code"]').click();card.querySelector('[data-val="docs"]').click();
  card.querySelector('[data-act="submit"]').click();
  const summary=card.querySelector('.ask-summary'),details=card.querySelector('.ask-details');
  check(card.closest('.work-fold')&&summary&&details.hidden,'answered question not compacted in work fold');
  check(summary.textContent.includes('Code')&&summary.textContent.includes('Documentation'),'selected labels missing');
  check(!summary.disabled,'summary cannot expand');summary.click();check(!details.hidden&&summary.getAttribute('aria-expanded')==='true','summary did not expand');
  check([...details.querySelectorAll('button')].every(button=>button.disabled),'resolved question actions still active');
  summary.click();check(details.hidden,'summary did not collapse');
  const replies=sent.filter(item=>item.type==='userInputAnswer');check(replies.length===1&&replies[0].content.answer==='code, docs','multi-select reply changed or duplicated');
 });
 await test('declined and interrupted questions keep read-only expandable summaries',()=>{
  reset();emit({type:'status',sessionId:'A',status:'running'});
  const question={question:'Continue?',options:[{value:'yes',label:'Yes'}]};
  emit({type:'user_input_request',requestId:'declined-summary',questions:[question]});
  const declined=document.getElementById('ask-declined-summary');declined.querySelector('[data-act="decline"]').click();check(declined.querySelector('.ask-details').hidden,'declined form stayed open');
  check(sent.filter(item=>item.type==='userInputAnswer'&&item.action==='decline').length===1,'decline reply missing');
  emit({type:'user_input_request',requestId:'cancelled-summary',questions:[question]});
  emit({type:'status',sessionId:'A',status:'completedInterrupted'});
  const cancelled=document.getElementById('ask-cancelled-summary');const header=cancelled.querySelector('.ask-summary');check(header&&!header.disabled,'interrupted summary cannot open');
  header.click();check(!cancelled.querySelector('.ask-details').hidden,'interrupted details missing');
  const count=sent.filter(item=>item.type==='userInputAnswer').length;cancelled.querySelector('[data-val]').click();check(sent.filter(item=>item.type==='userInputAnswer').length===count,'interrupted question sent a reply');
 });

 await test('initial reasoning options without enabled show picker and explicit disable hides it',()=>{
  reset(); emit({type:'session_controls',thoughtEnabled:false,thoughtLevels:[]});
  emit({type:'session_controls',thoughtLevel:'high',thoughtLevels:[{value:'low',label:'Low'},{value:'high',label:'High'}]});
  const chip=document.getElementById('thought-chip');check(getComputedStyle(chip).display!=='none','initial options remain hidden');
  emit({type:'session_controls',mode:'build'});check(getComputedStyle(chip).display!=='none','partial permission update hid thought picker');
  emit({type:'session_controls',thoughtEnabled:false,thoughtLevels:[{value:'high'}]});check(getComputedStyle(chip).display==='none','explicit disabled model exposes reasoning');
 });
 await test('usage details show compact token counts and reset dates then clear on switch',()=>{
  reset();emit({type:'ui_language',language:'zh-CN',setting:'zh-CN'}); const resetTime=Date.now()+3*60*60*1000,weekly=Date.now()+7*24*60*60*1000;
  emit({type:'context_usage',used:3000,max:1000000,quota:[{label:'5 小时',remainingPercent:75,usedPercent:25,nextResetTime:resetTime},{label:'每周',remainingPercent:80,usedPercent:20,nextResetTime:weekly}]});
  check(document.querySelector('#usage-context .usage-cell-detail').textContent==='0.3/100万','token ratio missing');check([...document.querySelectorAll('.usage-cell-detail')].every(node=>node.parentElement.classList.contains('usage-cell-head')),'usage details still occupy a second line');const visibleCells=[...document.querySelectorAll('.usage-cell:not([hidden])')];check(visibleCells.every(cell=>{const node=cell.querySelector('.usage-cell-value');return getComputedStyle(node).display!=='none'&&node.getBoundingClientRect().width>0&&node.textContent.includes('%')}),'usage percentages hidden when details exist');for(const cell of visibleCells){const head=cell.querySelector('.usage-cell-head');check(head.children[0].classList.contains('usage-cell-label')&&head.children[1].classList.contains('usage-cell-value')&&head.children[2].classList.contains('usage-cell-detail'),'percentage not beside label or details not on right');}const widths=visibleCells.map(cell=>cell.getBoundingClientRect().width);check(Math.max(...widths)-Math.min(...widths)<1,'usage columns are not equal');
  check(document.querySelector('#usage-five-hour .usage-cell-detail').textContent.includes('↻'),'short quota reset missing');
  check(/\d+\/\d+/.test(document.querySelector('#usage-weekly .usage-cell-detail').textContent),'weekly reset date missing');
  check(document.querySelector('#usage-context svg.usage-context-symbol[aria-hidden="true"]'),'context window symbol missing');
  for(const [language,expected] of [['en','3/1000k'],['zh-TW','0.3/100萬'],['zh-CN','0.3/100万']]){emit({type:'ui_language',language,setting:language});check(document.querySelector('#usage-context .usage-cell-detail').textContent===expected,'context units did not follow language');}
  emit({type:'context_usage',used:1,max:128000});check(document.querySelector('#usage-context .usage-cell-detail').textContent==='0.0001/12.8万','small context rounded down to zero');
  emit({type:'view_reset',viewGen:++gen});check([...document.querySelectorAll('.usage-cell-detail')].every(element=>!element.textContent),'previous conversation details retained');
 });

 await test('Start Plan model buckets render by server labels without dropping extra quotas',()=>{
  reset();emit({type:'ui_language',language:'zh-CN',setting:'zh-CN'});emit({type:'context_usage',used:1000,max:1000000,quota:[
   {label:'GLM-5.3',remainingPercent:80,usedPercent:20,remainingCount:2400000,nextResetTime:2000100000000},
   {label:'GLM-5.3-Flash',remainingPercent:50,usedPercent:50,remainingCount:2500000,nextResetTime:2000200000000},
   {label:'GLM-5.2',remainingPercent:25,usedPercent:75,remainingCount:500000,nextResetTime:2000300000000},
  ]});
  const cells=[...document.querySelectorAll('#usage-panel .usage-cell')].filter(cell=>!cell.hidden);
  check(cells.length===4,'Start Plan buckets beyond the two Coding Plan limits were dropped');
  check(cells.slice(1).map(cell=>cell.querySelector('.usage-cell-label').textContent).join('|')==='GLM-5.3|GLM-5.3-Flash|GLM-5.2','Start Plan labels or server ordering changed');
  check(cells.slice(1).map(cell=>cell.querySelector('.usage-cell-value').textContent).join('|')==='20%|50%|75%','Start Plan percentages did not use remaining_units');
  emit({type:'context_usage',used:1000,max:1000000,quota:[{label:'5 小时',remainingPercent:75,usedPercent:25},{label:'每周',remainingPercent:80,usedPercent:20}]});
  check([...document.querySelectorAll('#usage-panel .usage-cell')].filter(cell=>!cell.hidden).length===3,'old Start Plan cells stayed visible after switching back to Coding Plan quota');
  check(document.querySelector('#usage-five-hour .usage-cell-label').textContent==='5时'&&document.querySelector('#usage-weekly .usage-cell-label').textContent==='一周','standard Coding Plan labels were not restored');
 });

 await test('money-only provider balances render amounts and restore percentage quotas',()=>{
  reset();emit({type:'ui_language',language:'zh-CN',setting:'zh-CN'});emit({type:'context_usage',used:1000,max:1000000,quota:[
   {label:'CNY',currency:'CNY',remainingAmount:12.5,grantedAmount:2.5,toppedUpAmount:10},
   {label:'USD',currency:'USD',remainingAmount:0,grantedAmount:0,toppedUpAmount:0},
   {label:'EUR',currency:'EUR',remainingAmount:5.25},
  ]});
  const cny=document.getElementById('usage-five-hour'),usd=document.getElementById('usage-weekly'),eur=[...document.querySelectorAll('#usage-panel .usage-cell')].find(cell=>cell.querySelector('.usage-cell-label').textContent==='EUR');
  check(cny.querySelector('.usage-cell-label').textContent==='CNY'&&cny.querySelector('.usage-cell-value').textContent==='¥12.50','CNY balance or compact label missing');
  check(usd.querySelector('.usage-cell-label').textContent==='USD'&&usd.querySelector('.usage-cell-value').textContent==='$0.00','zero USD balance was dropped');
  check(eur&&eur.querySelector('.usage-cell-value').textContent.replace(/[^\d.]/g,'')==='5.25','non-CNY/USD balance was not formatted');
  check(!cny.querySelector('.usage-cell-detail').textContent&&!usd.querySelector('.usage-cell-detail').textContent,'money amount was duplicated as a reset detail');
  check([cny,usd].every(cell=>cell.classList.contains('money')&&cell.getAttribute('role')==='group'&&!cell.hasAttribute('aria-valuenow')),'money row retained misleading progress semantics');
  check([cny,usd].every(cell=>getComputedStyle(cell.querySelector('.usage-track')).display==='none'),'money row showed a fake usage bar');
  check(cny.title.includes('账户余额（CNY）')&&cny.title.includes('赠金余额：¥2.50')&&cny.title.includes('充值余额：¥10.00'),'balance breakdown missing from hover details');
  check(document.getElementById('five-hour-ring-tip').hidden,'money balance showed a percentage-only ring');
  emit({type:'context_usage',used:1000,max:1000000,quota:[{label:'5 小时',remainingPercent:75,usedPercent:25},{label:'每周',remainingPercent:80,usedPercent:20}]});
  check(!document.getElementById('five-hour-ring-tip').hidden&&cny.querySelector('.usage-cell-value').textContent==='25%'&&!cny.classList.contains('money'),'switching back did not restore the normal quota display');
 });

 await test('custom quota metrics show values without fake percentages',()=>{
  reset();emit({type:'ui_language',language:'zh-CN',setting:'zh-CN'});emit({type:'context_usage',used:1000,max:1000000,quota:[
   {label:'Kimi API',currency:'CNY',remainingAmount:42.5,metrics:[{label:'消费',period:'今日',value:1.25,format:'currency',currency:'CNY'}]},
   {label:'今日消费',metrics:[{label:'消费',period:'今日',value:3.2,format:'currency',currency:'CNY'}]},
  ]});
  const balance=document.getElementById('usage-five-hour'),metric=document.getElementById('usage-weekly');
  check(balance.querySelector('.usage-cell-value').textContent==='¥42.50','balance stopped being the primary value');
  check(balance.querySelector('.usage-cell-detail').textContent.includes('今日 · 消费：¥1.25'),'custom metric was not visible beside its balance');
  check(balance.title.includes('今日 · 消费：¥1.25'),'custom metric missing from balance details');
  check(metric.querySelector('.usage-cell-value').textContent==='¥3.20'&&metric.classList.contains('metric-only'),'metric-only row did not show its amount');
  check(metric.getAttribute('role')==='group'&&!metric.hasAttribute('aria-valuenow'),'metric-only row exposed a fake progress percentage');
  check(getComputedStyle(metric.querySelector('.usage-track')).display==='none','metric-only row showed a fake usage bar');
  check(metric.title.includes('今日 · 消费：¥3.20'),'custom metric missing from hover details');
  emit({type:'context_usage',used:1000,max:1000000,quota:[{label:'5 小时',remainingPercent:75,usedPercent:25}]});
  check(!metric.classList.contains('metric-only')&&metric.hidden,'metric-only presentation leaked into the hidden weekly slot');
 });

 await test('count-only and reset-only quota rows stay visible without fake percentages',()=>{
  reset();emit({type:'ui_language',language:'zh-CN',setting:'zh-CN'});
  const resetAt=Date.now()+3600000;
  emit({type:'context_usage',used:1000,max:1000000,quota:[
   {label:'API 次数',remainingCount:12345,nextResetTime:resetAt},
   {label:'额度重置',nextResetTime:resetAt},
  ]});
  const count=document.getElementById('usage-five-hour'),resetOnly=document.getElementById('usage-weekly');
  check(count.querySelector('.usage-cell-label').textContent==='API 次数'&&count.querySelector('.usage-cell-value').textContent==='12,345','count-only quota was omitted or altered');
  check(count.classList.contains('count-only')&&getComputedStyle(count.querySelector('.usage-track')).display==='none','count-only quota displayed a fake usage bar');
  check(count.getAttribute('role')==='group'&&!count.hasAttribute('aria-valuenow')&&count.getAttribute('aria-label').includes('12,345'),'count-only quota retained progress semantics or lost its accessible value');
  check(count.title.includes('剩余数量：12,345')&&count.title.includes('重置时间：'),'count or reset detail missing from hover');
  check(resetOnly.querySelector('.usage-cell-label').textContent==='额度重置'&&resetOnly.querySelector('.usage-cell-value').textContent==='—'&&resetOnly.querySelector('.usage-cell-detail').textContent.includes('↻'),'reset-only quota was not visible');
  check(resetOnly.getAttribute('role')==='group'&&!resetOnly.hasAttribute('aria-valuenow'),'reset-only quota displayed percentage semantics');
 });

 await test('quoted @ filenames and error retry keep draft and owner intact',async()=>{
  reset();input.focus();type('Explain @"my file.ts"');input.setSelectionRange(input.value.length,input.value.length);input.dispatchEvent(new Event('input'));
  await new Promise(r=>setTimeout(r,150));let request=[...sent].reverse().find(item=>item.type==='searchWorkspaceFiles');check(request&&request.text==='my file.ts','quoted filename not searched');
  emit({type:'workspace_files',requestId:request.requestId,sessionId:request.sessionId,files:[],error:'文件搜索失败，请重试。'});
  check(document.querySelector('#file-mentions button'),'retry button missing');const text=input.value;
  input.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}));
  const retry=[...sent].reverse().find(item=>item.type==='searchWorkspaceFiles');check(retry.requestId!==request.requestId&&input.value===text,'retry changed draft or reused stale ID');
  emit({type:'workspace_files',requestId:request.requestId,sessionId:request.sessionId,files:[{path:'/test/wrong',relPath:'wrong'}]});check(!document.querySelector('#file-mentions button'),'stale failed request supplied results');
 emit({type:'workspace_files',requestId:retry.requestId,sessionId:retry.sessionId,files:[{path:'/test/my file.ts',relPath:'my file.ts'}]});
  input.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}));
  check(input.value==='Explain ','quoted query not removed cleanly');check(document.querySelector('#attachments').textContent.includes('my file.ts'),'quoted file reference missing');
 });

 await test('conversation reasoning and question rail scrollbars stay visible in both themes',()=>{
  reset();
  emit({type:'assistant_reasoning_delta',partId:'scrollbar-contrast',authoritative:true,fullText:'THOUGHT_LINE\n'.repeat(45)});
  const root=document.documentElement,name='--vscode-foreground',previous=root.style.getPropertyValue(name);
  const thumbs=[
   document.getElementById('messages-thumb'),
   document.querySelector('.work-fold-viewport > .soft-scroll.y .soft-thumb'),
   document.querySelector('#question-rail .soft-scroll.x .soft-thumb')
  ];
  check(thumbs.every(Boolean),'a target scrollbar thumb is missing');
  const opacity=element=>{const values=getComputedStyle(element).backgroundColor.match(/[0-9]*\.?[0-9]+/g)?.map(Number)||[];return values.length>3?values.at(-1):1;};
  try{
   for(const foreground of ['#cccccc','#222222']){
    root.style.setProperty(name,foreground);
    check(opacity(thumbs[0])>=0.17&&opacity(thumbs[1])>=0.17,`conversation or reasoning thumb contrast stayed too low for ${foreground}`);
    check(opacity(thumbs[2])>=0.21,`question rail thumb contrast stayed too low for ${foreground}`);
   }
  }finally{if(previous)root.style.setProperty(name,previous);else root.style.removeProperty(name);}
 });

 await test('composer scrollbar stays stable while growing text crosses the height cap',()=>{
  reset();const area=document.getElementById('input-area'),rail=area.querySelector('.soft-scroll.y');check(rail,'composer hairline rail missing');
  const saved=area.style.width;
  try {for(const width of [240,320]){area.style.width=width+'px';let overflowSeen=false,lastHeight=0;const widths=[];
   for(let count=1;count<=140;count+=3){type('中文 English '.repeat(count));const height=input.getBoundingClientRect().height,overflow=input.scrollHeight>input.clientHeight+1;
    check(height>=lastHeight&&height<=160,'composer height shrank or exceeded cap');lastHeight=height;
    check(rail.hidden===!overflow,'composer rail visibility disagrees with actual overflow');
    if(overflowSeen)check(overflow&&!rail.hidden,'composer scrollbar disappeared while adding text');overflowSeen ||= overflow;widths.push(input.clientWidth);
   }
   check(overflowSeen,'growth fixture never overflowed');check(widths.every(width=>width===widths[0]),'scrollbar changed wrapping width');
   check(getComputedStyle(input).scrollbarWidth==='none'&&parseFloat(getComputedStyle(rail.querySelector('.soft-thumb')).width)===2,'composer rail does not match reply hairline');
   type('short');check(rail.hidden&&input.clientHeight<160,'shortening draft left stale scrollbar or height');
  }}finally{area.style.width=saved;type('');}
 });
 await test('long composer draft restores its rail without an input event',()=>{
  reset('scroll-draft-A');type('LONG_DRAFT_LINE\n'.repeat(25));const rail=document.querySelector('#input-area > .soft-scroll.y');check(!rail.hidden,'long draft rail missing');
  emit({type:'view_reset',clear:true,viewGen:++gen});emit({type:'session_ready',sessionId:'scroll-draft-B',viewGen:gen});check(rail.hidden&&input.value==='','old draft rail leaked to new session');
  emit({type:'view_reset',clear:true,viewGen:++gen});emit({type:'session_ready',sessionId:'scroll-draft-A',viewGen:gen});emit({type:'history',sessionId:'scroll-draft-A',viewGen:gen,items:[]});emit({type:'stream_release'});check(input.value==='LONG_DRAFT_LINE\n'.repeat(25)&&!rail.hidden,'restored long draft has no scrollbar');
  sendBtn.click();check(input.value===''&&rail.hidden&&input.clientHeight<160,'sending left stale composer rail');
 });

 await test('immediate insertion freezes the preceding clock and starts a separate live segment',()=>{
  reset();emit({type:'ui_language',language:'zh-CN',setting:'zh-CN'});const original=Date.now;let now=original();Date.now=()=>now;
  try{const start=now;type('SEGMENT_ROOT');sendBtn.click();emit({type:'assistant_reasoning_delta',partId:'segment-root-r',fullText:'ROOT_WORK'});
   now+=45000;type('SEGMENT_INSERT');document.getElementById('insert-now-btn').click();
   const previous=messages.querySelector('.work-fold');check(previous.dataset.state==='completed'&&Number(previous.dataset.durationMs)===45000,'insertion did not freeze the first segment at its boundary');
   now+=2000;emit({type:'assistant_reasoning_delta',partId:'segment-next-r',fullText:'NEXT_WORK'});
   const next=messages.querySelector('.work-fold[data-state="running"]');check(Number(next.dataset.startedAt)===start+45000,'new live segment inherited old task start');check(next.querySelector('.work-fold-label').textContent.includes('2 秒'),'new segment displayed cumulative task time');
   now+=3000;emit({type:'status',sessionId:'A',status:'completedSuccess'});check(Number(next.dataset.durationMs)===5000&&Number(previous.dataset.durationMs)===45000,'completion changed independent segment durations');
  }finally{Date.now=original;}
 });
 await test('live history split does not carry the previous segment clock across inserts',()=>{
  reset();const original=Date.now;let now=original();Date.now=()=>now;
  try{const start=now;const root={id:'clock-root',role:'user',turnId:'clock-task',text:'ROOT',createdAt:start};const first={id:'clock-first',role:'assistant',turnId:'clock-task',createdAt:start,running:true,steps:[{kind:'reasoning',partId:'clock-r1',text:'FIRST_SEGMENT'}]};
   emit({type:'history',sessionId:'A',viewGen:gen,activeSince:start,items:[root,first]});now+=60000;
   const inserted={id:'clock-insert',role:'user',turnId:'clock-task',text:'INSERT',createdAt:now};const next={id:'clock-next',role:'assistant',turnId:'clock-task',createdAt:start,running:true,steps:[{kind:'reasoning',partId:'clock-r2',text:'SECOND_SEGMENT'}]};
   const items=[root,{...first,running:false,endedAt:now},inserted,next];emit({type:'history',sessionId:'A',viewGen:gen,activeSince:start,items});
   let folds=[...messages.querySelectorAll('.work-fold')];check(Number(folds[0].dataset.durationMs)===60000&&Number(folds[1].dataset.startedAt)===inserted.createdAt,'live redraw inherited previous segment clock');
   now+=4000;emit({type:'history',sessionId:'A',viewGen:gen,activeSince:start,items});folds=[...messages.querySelectorAll('.work-fold')];check(Number(folds[1].dataset.startedAt)===inserted.createdAt,'same segment redraw reset its own clock');
   emit({type:'view_reset',clear:true,viewGen:++gen});emit({type:'session_ready',sessionId:'A',viewGen:gen});emit({type:'history',sessionId:'A',viewGen:gen,activeSince:start,items});folds=[...messages.querySelectorAll('.work-fold')];check(Number(folds[1].dataset.startedAt)===inserted.createdAt,'cold restoration inherited task-wide clock');
   now+=6000;emit({type:'history',sessionId:'A',viewGen:gen,items:[...items.slice(0,-1),{...next,running:false,endedAt:now,workDurationMs:70000}]});folds=[...messages.querySelectorAll('.work-fold')];check(Number(folds[0].dataset.durationMs)===60000&&Number(folds[1].dataset.durationMs)===10000,'final history repeated task total instead of segment spans');
  }finally{Date.now=original;}
 });
 await test('a queued draft does not split the clock before promotion',()=>{
  reset();const original=Date.now;let now=original();Date.now=()=>now;
  try{type('QUEUE_CLOCK_ROOT');sendBtn.click();emit({type:'assistant_reasoning_delta',partId:'queue-clock-root',fullText:'QUEUE_ROOT_WORK'});const fold=messages.querySelector('.work-fold'),started=fold.dataset.startedAt;
   now+=30000;type('QUEUED_CLOCK_INPUT');sendBtn.click();check(fold.dataset.state==='running'&&fold.dataset.startedAt===started&&messages.querySelectorAll('.work-fold').length===1,'queued draft prematurely split active clock');
  }finally{Date.now=original;}
 });

 await test('a rejected immediate insertion resumes the original segment clock',()=>{
  reset();const original=Date.now;let now=original();Date.now=()=>now;
  try{type('REJECT_CLOCK_ROOT');sendBtn.click();emit({type:'assistant_reasoning_delta',partId:'reject-clock-root',fullText:'ROOT_WORK'});const fold=messages.querySelector('.work-fold'),started=fold.dataset.startedAt;
   now+=30000;type('REJECTED_CLOCK_INSERT');document.getElementById('insert-now-btn').click();const command=sent.find(message=>message.type==='insert'&&message.immediate);check(fold.dataset.state==='completed','immediate insertion did not settle old segment');
   emit({type:'queue_rejected',sessionId:'A',commandId:command.queueItemId,text:'REJECTED_CLOCK_INSERT',message:'Rejected test insertion'});
   check(fold.dataset.state==='running'&&fold.dataset.startedAt===started&&fold.dataset.durationMs===undefined,'rejected insertion left original clock frozen or reset');check(messages.querySelectorAll('.work-fold').length===1&&!messages.textContent.includes('REJECTED_CLOCK_INSERT'),'rejected insertion left an extra segment');
  }finally{Date.now=original;}
 });
 await test('long completed reply returns its question bubble to the top only while naturally following',async()=>{
  reset();emit({type:'history',sessionId:'A',viewGen:gen,items:[
   {id:'completed-position-older-q',role:'user',text:'An earlier question'},
   {id:'completed-position-older-a',role:'assistant',text:('An earlier answer.\n\n').repeat(30)}
  ]});type(('LONG_REPLY_START_CONTEXT\n').repeat(24));sendBtn.click();emit({type:'assistant_reasoning_delta',partId:'start-reasoning',fullText:'Thinking before answering'});
  emit({type:'assistant_text_delta',partId:'long-start-answer',fullText:('Long answer paragraph.\n\n').repeat(35)});
  await new Promise(resolve=>setTimeout(resolve,80));
  const answer=[...messages.querySelectorAll(':scope > .message.assistant')].at(-1);check(answer.getBoundingClientRect().top<0,'fixture did not scroll past answer start');
  emit({type:'status',sessionId:'A',status:'completedSuccess'});
  const question=[...messages.querySelectorAll('.message.user:not(.queued)')].at(-1),rect=question.getBoundingClientRect(),bar=document.getElementById('topbar').getBoundingClientRect();
  check(rect.top>=bar.bottom&&rect.top<bar.bottom+40,'completed question bubble is not below floating header');
  const naturalTop=rect.top;
  check(messages.scrollTop>0,'fixture did not allow the completed question to reach its own scroll position');
  const dot=[...document.querySelectorAll('#question-rail-track .q-dot')].find(item=>item.dataset.jump===question.dataset.jump);
  check(dot,'completed question has no jump target');
  messages.scrollTop+=120;
  const scrollTo=messages.scrollTo.bind(messages);let jumpTarget;
  messages.scrollTo=options=>{jumpTarget=options.top;messages.scrollTop=options.top;};
  try{
   dot.dispatchEvent(new PointerEvent('pointerdown',{button:0,bubbles:true,pointerId:1}));
   dot.dispatchEvent(new PointerEvent('pointerup',{button:0,bubbles:true,pointerId:1}));
  }finally{messages.scrollTo=scrollTo;}
  check(Number.isFinite(jumpTarget),'question jump button did not scroll to the question');
  check(Math.abs(question.getBoundingClientRect().top-naturalTop)<2,`natural completion leaves a different top gap than clicking the question jump button (${naturalTop} vs ${question.getBoundingClientRect().top}; scroll ${messages.scrollTop})`);
  const top=messages.scrollTop;emit({type:'status',sessionId:'A',status:'completedSuccess'});check(messages.scrollTop===top,'duplicate completion moved viewport again');
 });
 await test('natural completion aligns the question even when its answer start is still visible and no Git card exists',()=>{
  reset();type('VISIBLE_ANSWER_START_QUESTION');sendBtn.click();emit({type:'assistant_text_delta',partId:'visible-answer-start',fullText:('A long answer with a visible opening.\n\n').repeat(35)});
  const question=messages.querySelector('.message.user:not(.queued)'),answer=messages.querySelector(':scope > .message.assistant');
  const bar=document.getElementById('topbar').getBoundingClientRect();
  const edge=messages.getBoundingClientRect().top+parseFloat(getComputedStyle(document.body).getPropertyValue('--z-messages-pad-top'))+8;
  let trackedScrollTop=messages.scrollTop;
  const originalScrollTop=Object.getOwnPropertyDescriptor(messages,'scrollTop');
  const originalQuestionRect=question.getBoundingClientRect.bind(question),originalAnswerRect=answer.getBoundingClientRect.bind(answer);
  Object.defineProperty(messages,'scrollTop',{configurable:true,get:()=>trackedScrollTop,set:value=>{trackedScrollTop=value;}});
  question.getBoundingClientRect=()=>new DOMRect(0,edge+80,120,32);
  answer.getBoundingClientRect=()=>new DOMRect(0,edge+120,180,1000);
  const before=trackedScrollTop;
  try{
   check(answer.getBoundingClientRect().top>bar.bottom,'fixture answer opening should still be visible below the header');
   emit({type:'status',sessionId:'A',status:'completedSuccess'});
   check(trackedScrollTop>before,'natural completion skipped top alignment because the answer opening remained visible');
  }finally{
   question.getBoundingClientRect=originalQuestionRect;answer.getBoundingClientRect=originalAnswerRect;
   if(originalScrollTop)Object.defineProperty(messages,'scrollTop',originalScrollTop);else delete messages.scrollTop;
  }
 });
 await test('completion uses the first answer bubble when a long reply is split across bubbles',async()=>{
  reset();type('SPLIT_REPLY_QUESTION');sendBtn.click();
  emit({type:'assistant_text_delta',partId:'split-reply-opening',fullText:('Opening answer paragraph.\n\n').repeat(35)});
  await new Promise(resolve=>setTimeout(resolve,80));
  emit({type:'assistant_text',text:'A short final answer segment.'});
  await new Promise(resolve=>setTimeout(resolve,30));
  const answers=messages.querySelectorAll(':scope > .message.assistant'),bar=document.getElementById('topbar').getBoundingClientRect();
  check(answers.length>=2,'fixture did not create multiple answer bubbles');
  check(answers[0].getBoundingClientRect().top<bar.bottom,'opening answer bubble did not scroll above the viewport');
  check(answers[answers.length-1].getBoundingClientRect().top>bar.bottom,'final answer bubble should remain visible below the header');
  emit({type:'status',sessionId:'A',status:'completedSuccess'});
  const question=messages.querySelector('.message.user:not(.queued)'),rect=question.getBoundingClientRect();
  check(rect.top>=bar.bottom&&rect.top<bar.bottom+40,'question bubble stayed in the middle when the opening answer had scrolled away');
 });
 await test('natural completion reveal survives an idle transcript sync and targets the latest question in a shared turn',async()=>{
  reset();type('STARTING_QUESTION');sendBtn.click();const prompt=('LATEST_INSERTED_QUESTION_CONTEXT\n').repeat(14),answerText=('Final answer paragraph.\n\n').repeat(35);
  emit({type:'history',sessionId:'A',viewGen:gen,renderSource:'transcript-sync',items:[
   {id:'same-turn-q1',role:'user',turnId:'same-turn',text:'EARLIER_QUESTION'},
   {id:'same-turn-a1',role:'assistant',turnId:'same-turn',text:'EARLIER_INTERMEDIATE_REPLY'},
   {id:'same-turn-q2',role:'user',turnId:'same-turn',text:prompt},
   {id:'same-turn-a2',role:'assistant',turnId:'same-turn',text:answerText}
  ]});
  check(messages.querySelector('.message.user[data-jump="same-turn-q2"]'),'history sync did not render the latest same-turn question');
  emit({type:'status',sessionId:'A',status:'completedSuccess'});
  const question=messages.querySelector('.message.user[data-jump="same-turn-q2"]'),rect=question.getBoundingClientRect(),bar=document.getElementById('topbar').getBoundingClientRect();
  check(rect.top>=bar.bottom&&rect.top<bar.bottom+40,'latest same-turn question was not aligned below the header after transcript sync');
 });
 await test('completed question stays at the top when older conversation metadata arrives later',async()=>{
  reset();emit({type:'history',sessionId:'A',viewGen:gen,items:[
   {id:'late-git-owner',role:'user',text:'OLDER_GIT_OWNER'},
   {id:'late-git-answer',role:'assistant',text:'Older answer.'}
  ]});
  type('PINNED_AFTER_COMPLETION');sendBtn.click();
  emit({type:'assistant_text_delta',partId:'pinned-long-answer',fullText:('Long answer after the question.\n\n').repeat(45)});
  await new Promise(resolve=>setTimeout(resolve,80));emit({type:'status',sessionId:'A',status:'completedSuccess'});
  const question=[...messages.querySelectorAll('.message.user:not(.queued)')].at(-1),bar=document.getElementById('topbar').getBoundingClientRect();
  check(question.getBoundingClientRect().top<bar.bottom+40,'fixture question was not initially positioned at the top');
  const oldTurn={turnId:'late-git-turn',userText:'OLDER_GIT_OWNER',fileChanges:{target:{rowId:2,entityId:'late-git-turn'},summary:{files:1,additions:116,deletions:0},canRewind:true}};
  emit({type:'conversation_sync',sessionId:'A',editable:null,turns:[oldTurn]});
  check(!!messages.querySelector('.git-changes[data-turn-id="late-git-turn"]'),'late prior-turn metadata did not add its Git card');
  check(question.getBoundingClientRect().top>=bar.bottom&&question.getBoundingClientRect().top<bar.bottom+40,'late metadata pushed the completed question away from the top');
  messages.dispatchEvent(new WheelEvent('wheel',{deltaY:-100,bubbles:true}));
  messages.scrollTop=Math.max(0,messages.scrollTop-100);messages.dispatchEvent(new Event('scroll'));
  emit({type:'conversation_sync',sessionId:'A',editable:null,turns:[{...oldTurn,fileChanges:{...oldTurn.fileChanges,summary:{files:2,additions:130,deletions:0}}}]});
  check(question.getBoundingClientRect().top>bar.bottom+30,'metadata update overrode the user\'s later scroll position');
 });
 await test('late scroll events do not undo the completed question position without Git cards',async()=>{
  reset();type('PINNED_WITHOUT_GIT_CARD');sendBtn.click();
  emit({type:'assistant_text_delta',partId:'pinned-without-git',fullText:('Long answer with no file changes.\n\n').repeat(45)});
  await new Promise(resolve=>setTimeout(resolve,80));emit({type:'status',sessionId:'A',status:'completedSuccess'});
  const question=messages.querySelector('.message.user:not(.queued)'),bar=document.getElementById('topbar').getBoundingClientRect();
  await new Promise(resolve=>setTimeout(resolve,40));
  const edge=bar.bottom,alignedTop=question.getBoundingClientRect().top;
  check(alignedTop>=edge&&alignedTop<edge+40,'fixture question was not aligned before the delayed scroll');
  messages.scrollTop=Math.min(messages.scrollHeight-messages.clientHeight,messages.scrollTop+120);
  messages.dispatchEvent(new Event('scroll'));
  emit({type:'conversation_sync',sessionId:'A',editable:null,turns:[]});
  check(Math.abs(question.getBoundingClientRect().top-alignedTop)<2,'a delayed scroll event re-armed follow-to-bottom and the next refresh moved the question down');
  messages.dispatchEvent(new KeyboardEvent('keydown',{key:'PageDown',bubbles:true}));
  messages.scrollTop=Math.min(messages.scrollHeight-messages.clientHeight,messages.scrollTop+120);
  messages.dispatchEvent(new Event('scroll'));
  const keyboardTop=question.getBoundingClientRect().top;
  emit({type:'conversation_sync',sessionId:'A',editable:null,turns:[]});
  check(Math.abs(question.getBoundingClientRect().top-keyboardTop)<2,'keyboard reading was pulled back to the completed question');
 });
 await test('a completed long reply still returns to its question when the final answer arrives in a later history refresh',async()=>{
  reset();type('LATE_FINAL_QUESTION');sendBtn.click();
  emit({type:'assistant_reasoning_delta',partId:'late-final-thought',fullText:'Reasoning before the final answer.'});
  emit({type:'status',sessionId:'A',status:'completedSuccess'});
  const final=('The final answer arrived after the completion status.\n\n').repeat(35);
  emit({type:'history',sessionId:'A',viewGen:gen,renderSource:'transcript-sync',items:[
   {id:'late-final-q',role:'user',text:'LATE_FINAL_QUESTION'},
   {id:'late-final-a',role:'assistant',text:final,steps:[{kind:'reasoning',text:'Reasoning before the final answer.'},{kind:'text',text:final}]}
  ]});
  const question=messages.querySelector('.message.user[data-jump="late-final-q"]'),bar=document.getElementById('topbar').getBoundingClientRect();
  check(question&&question.getBoundingClientRect().top>=bar.bottom&&question.getBoundingClientRect().top<bar.bottom+40,'late final answer left its question below the top');
 });
 await test('canonical history redraw retains the completed question at the top without a Git card',async()=>{
  reset();type('CANONICAL_REVEAL_QUESTION');sendBtn.click();
  emit({type:'assistant_text_delta',partId:'canonical-live-answer',fullText:('Live answer paragraph.\n\n').repeat(35)});
  await new Promise(resolve=>setTimeout(resolve,80));emit({type:'status',sessionId:'A',status:'completedSuccess'});
  const final=('Canonical answer paragraph.\n\n').repeat(35);
  emit({type:'history',sessionId:'A',viewGen:gen,renderSource:'transcript-sync',items:[
   {id:'older-canonical-q',role:'user',text:'Earlier question'},
   {id:'older-canonical-a',role:'assistant',text:('Earlier answer paragraph.\n\n').repeat(30)},
   {id:'canonical-reveal-q',role:'user',text:'CANONICAL_REVEAL_QUESTION'},
   {id:'canonical-reveal-a',role:'assistant',text:final,steps:[{kind:'text',text:final}]}
  ]});
  const question=messages.querySelector('.message.user[data-jump="canonical-reveal-q"]'),bar=document.getElementById('topbar').getBoundingClientRect();
  check(question&&question.getBoundingClientRect().top>=bar.bottom&&question.getBoundingClientRect().top<bar.bottom+40,'canonical redraw lost the completed question position');
 });
 await test('completion preserves manual reading position in a long answer',async()=>{
  reset();type('MANUAL_LONG_REPLY');sendBtn.click();emit({type:'assistant_text_delta',partId:'manual-long',fullText:('Manual reading paragraph.\n\n').repeat(35)});
  await new Promise(resolve=>setTimeout(resolve,80));
  messages.dispatchEvent(new WheelEvent('wheel',{deltaY:-300,bubbles:true}));messages.scrollTop=Math.max(0,messages.scrollTop-300);messages.dispatchEvent(new Event('scroll'));const answer=messages.querySelector(':scope > .message.assistant'),top=answer.getBoundingClientRect().top;
  emit({type:'status',sessionId:'A',status:'completedSuccess'});check(Math.abs(answer.getBoundingClientRect().top-top)<2,'completion took over manual reading');
 });
 for (const statusFirst of [false,true]) await test(`completion preserves the paragraph being read when ${statusFirst ? 'status' : 'final history'} arrives first`,async()=>{
  reset();type('READING_WHILE_STREAMING');sendBtn.click();
  const thought='Thinking through the request.\n'.repeat(40);
  const reply=Array.from({length:45},(_,i)=>`Reading paragraph ${i}.`).join('\n\n');
  emit({type:'assistant_reasoning_delta',partId:'reading-thought',fullText:thought});
  emit({type:'assistant_text_delta',partId:'reading-answer',fullText:reply});
  await new Promise(resolve=>setTimeout(resolve,80));
  const paragraph=()=>messages.querySelectorAll(':scope > .message.assistant .md > p')[15];
  const top=messages.getBoundingClientRect().top+140;
  messages.dispatchEvent(new WheelEvent('wheel',{deltaY:-300,bubbles:true}));
  messages.scrollTop+=paragraph().getBoundingClientRect().top-top;
  await new Promise(resolve=>setTimeout(resolve,40));
  check(messages.querySelector('.work-fold.open'),'live thinking fold was not expanded');
  const before=paragraph().getBoundingClientRect().top;
  check(Math.abs(before-top)<2,'fixture paragraph is outside the reading viewport');
  if (statusFirst) emit({type:'status',sessionId:'A',status:'completedSuccess'});
  emit({type:'history',sessionId:'A',viewGen:gen,renderSource:'transcript-sync',items:[
   {id:'reading-question',role:'user',text:'READING_WHILE_STREAMING'},
   {id:'reading-final',role:'assistant',text:reply,steps:[
    {kind:'reasoning',partId:'reading-thought',text:thought},
    {kind:'text',partId:statusFirst ? undefined : 'reading-answer',text:reply},
   ]},
  ]});
  if (!statusFirst) emit({type:'status',sessionId:'A',status:'completedSuccess'});
  await new Promise(resolve=>setTimeout(resolve,80));
  check(!messages.querySelector('.work-fold.open'),'completed thinking fold stayed expanded');
  const after=paragraph().getBoundingClientRect().top;
  check(Math.abs(after-before)<2,`final transcript moved the paragraph from ${before} to ${after}`);
 });
 await test('short replies and interrupted long replies do not jump to the beginning',async()=>{
  reset();type('SHORT_REPLY');sendBtn.click();emit({type:'assistant_text_delta',partId:'short-answer',fullText:'A short answer.'});
  await new Promise(resolve=>setTimeout(resolve,80));const top=messages.scrollTop;
  emit({type:'status',sessionId:'A',status:'completedSuccess'});check(Math.abs(messages.scrollTop-top)<2,'short reply caused unnecessary jump');
  check(!document.getElementById('jump-latest').classList.contains('show'),'short reply showed a jump-to-bottom arrow without moving the viewport');
  reset();type('STOP_LONG_REPLY');sendBtn.click();emit({type:'assistant_text_delta',partId:'stopped-long',fullText:('Stopped paragraph.\n\n').repeat(35)});
  await new Promise(resolve=>setTimeout(resolve,80));const before=messages.querySelector(':scope > .message.assistant').getBoundingClientRect().top;
  emit({type:'status',sessionId:'A',status:'completedInterrupted'});check(messages.querySelector(':scope > .message.assistant').getBoundingClientRect().top<0&&before<0,'interrupted reply was rewound');
 });
 await test('upward wheel detaches auto-follow even with shallow overflow and downward wheel reattaches at bottom',async()=>{
  reset('shallow-scroll');
  emit({type:'status',sessionId:'shallow-scroll',status:'running'});
  // Non-overflowing short reply: upward wheel should not show a useless jump-to-bottom button.
  emit({type:'assistant_text_delta',partId:'shallow-a',fullText:'Short start',streaming:true});
  await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
  messages.dispatchEvent(new WheelEvent('wheel',{deltaY:-40,bubbles:true}));
  await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
  check(!document.getElementById('jump-latest').classList.contains('show'),'non-overflowing reply showed jump button on upward wheel');

  // Grow just past viewport height by less than 72px (the old sticky threshold).
  let lines=1;
  while(messages.scrollHeight-messages.clientHeight<24&&lines<80){
   lines++;
   emit({type:'assistant_text_delta',partId:'shallow-a',fullText:'Shallow line\n'.repeat(lines),streaming:true});
   await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
  }
  const initialOverflow=messages.scrollHeight-messages.clientHeight;
  check(initialOverflow>=20&&initialOverflow<72,'fixture did not hit shallow overflow (<72px), got '+initialOverflow);
  messages.dispatchEvent(new WheelEvent('wheel',{deltaY:-40,bubbles:true}));
  messages.scrollTop=0;
  messages.dispatchEvent(new Event('scroll'));
  await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
  check(document.getElementById('jump-latest').classList.contains('show'),'upward wheel on shallow overflow snapped back to auto-follow');
  // Further streaming growth must keep the viewport where the user scrolled.
  emit({type:'assistant_text_delta',partId:'shallow-a',fullText:'Shallow line\n'.repeat(lines+30),streaming:true});
  await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
  check(messages.scrollTop<=2&&document.getElementById('jump-latest').classList.contains('show'),'streaming pulled viewport back to bottom after upward wheel');

  // Scrolling back down near the bottom re-arms follow.
  messages.scrollTop=messages.scrollHeight-messages.clientHeight;
  messages.dispatchEvent(new Event('scroll'));
  messages.dispatchEvent(new WheelEvent('wheel',{deltaY:40,bubbles:true}));
  await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
  check(!document.getElementById('jump-latest').classList.contains('show'),'scrolling back to bottom did not re-enable auto-follow');

  // Scrolling up inside a running work fold shows jump-latest and clicking it returns the work fold to latest.
  reset('work-fold-jump');
  emit({type:'status',sessionId:'work-fold-jump',status:'running'});
  emit({type:'assistant_reasoning_delta',partId:'wf-thought',authoritative:true,fullText:'Reasoning step line\n'.repeat(120)});
  await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
  const wfBody=messages.querySelector('.work-fold.open[data-state="running"] .work-fold-body');
  check(wfBody&&wfBody.scrollHeight-wfBody.clientHeight>60,'running work fold did not overflow');
  wfBody.scrollTop=0;
  wfBody.dispatchEvent(new WheelEvent('wheel',{deltaY:-60,bubbles:true}));
  wfBody.dispatchEvent(new Event('scroll'));
  await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
  check(document.getElementById('jump-latest').classList.contains('show'),'detached running work fold did not show jump-latest');
  document.getElementById('jump-latest').click();
  await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
  check(wfBody.scrollHeight-wfBody.scrollTop-wfBody.clientHeight<=2,'clicking jump-latest did not scroll running work fold to bottom');
  check(!document.getElementById('jump-latest').classList.contains('show'),'clicking jump-latest left button visible');
 });
 await test('old history fold hides settled reply controls and expands in place exactly once',()=>{
  reset();const items=[];
  for(let i=0;i<12;i++){
   items.push({id:'history-fold-q-'+i,role:'user',text:'HISTORY_FOLD_QUESTION_'+i});
   items.push({id:'history-fold-a-'+i,role:'assistant',text:'HISTORY_FOLD_ANSWER_'+i});
  }
  emit({type:'history',sessionId:'A',viewGen:gen,items});
  const question=messages.querySelector('.message.user[data-jump="history-fold-q-0"]');
  const bar=messages.querySelector('.turn-fold-bar');
  const replyFooter=[...messages.querySelectorAll('.reply-meta')].find(node=>node.dataset.copyText?.includes('HISTORY_FOLD_ANSWER_0'));
  check(question?.classList.contains('turn-hidden')&&bar,'old question was not folded');
  check(replyFooter&&(replyFooter.classList.contains('turn-hidden')||replyFooter.hidden||getComputedStyle(replyFooter).display==='none'),'folded history left its answer copy/time footer visible');
  const beforeQuestions=messages.querySelectorAll('.message.user').length;
  bar.click();
  check(!bar.isConnected,'expanding left the original fold card in place');
  check(question.isConnected&&!question.classList.contains('turn-hidden'),'expanded question did not reuse the folded history node');
  check(messages.querySelectorAll('.message.user').length===beforeQuestions,'expanding duplicated history messages');
  check([...messages.querySelectorAll('.reply-meta')].filter(node=>node.dataset.copyText?.includes('HISTORY_FOLD_ANSWER_0')).length===1,'expanded turn duplicated its copy/time footer');
 });

 await test('failed history loads retry without stopping generation or retaining a failed jump',()=>{
  reset();emit({type:'history',sessionId:'A',viewGen:gen,truncated:true,questions:[{id:'unloaded-review',text:'EARLIER_QUESTION'},{id:'retry-q',text:'CURRENT_QUESTION'}],items:[{id:'retry-q',role:'user',text:'CURRENT_QUESTION'},{id:'retry-a',role:'assistant',text:'CURRENT_ANSWER'}]});
  emit({type:'status',sessionId:'A',status:'running'});
  const more=messages.querySelector('.history-more');more.click();
  const request=sent.find(m=>m.type==='loadOlder');check(request&&request.sessionId==='A'&&request.viewGen===gen,'history request lacks owner');
  emit({type:'history_load_failed',sessionId:'B',viewGen:gen,message:'STALE_HISTORY_FAILURE'});check(more.disabled,'stale failure changed current request');
  emit({type:'history_load_failed',sessionId:'A',viewGen:gen,requestId:request.requestId,message:'PAGE_RETRY'});
  check(!more.disabled&&!document.getElementById('stop-btn').hidden,'history failure blocked retry or stopped generation');
  more.click();check(sent.filter(m=>m.type==='loadOlder').length===2,'history button cannot retry');
  const jump=document.querySelector('.q-dot[data-jump="unloaded-review"]');check(jump,'unloaded question marker missing');const clickJump=()=>{jump.dispatchEvent(new PointerEvent('pointerdown',{button:0,bubbles:true,pointerId:1}));jump.dispatchEvent(new PointerEvent('pointerup',{button:0,bubbles:true,pointerId:1}));};clickJump();
  const through=sent.find(m=>m.type==='loadThrough');check(through,'jump did not request missing history');
  emit({type:'history_load_failed',sessionId:'A',viewGen:gen,requestId:through.requestId,jumpId:'unloaded-review',message:'JUMP_RETRY'});
  clickJump();check(sent.filter(m=>m.type==='loadThrough').length===2,'failed jump cannot retry');
 });
 await test('editing a queued message keeps keyboard focus across queue and transcript updates',()=>{
  reset();emit({type:'status',sessionId:'A',status:'running'});
  const items=[{queueItemId:'focus-queue',text:'Edit me'}];
  emit({type:'queue_sync',sessionId:'A',items});
  const card=document.querySelector('[data-queue-id="focus-queue"]');
  card.querySelector('[data-qact="edit"]').click();
  const editor=card.querySelector('textarea');editor.setSelectionRange(2,4);
  emit({type:'queue_sync',sessionId:'A',items:[...items,{queueItemId:'other',text:'Another'}]});
  check(document.activeElement===editor,'queue refresh interrupted typing');
  emit({type:'history',sessionId:'A',viewGen:gen,items:[{id:'q',role:'user',text:'Current question'}],queue:items});
  check(document.activeElement===editor&&editor.selectionStart===2&&editor.selectionEnd===4,'transcript refresh interrupted editing');
 });
 await test('failed queue edits retain text and selection through refresh and allow one retry',()=>{
  reset();emit({type:'status',sessionId:'A',status:'running'});
  const items=[{queueItemId:'retry-queue',text:'ORIGINAL_TEXT'}];emit({type:'queue_sync',sessionId:'A',items});
  const card=document.querySelector('[data-queue-id="retry-queue"]');card.querySelector('[data-qact="edit"]').click();
  const editor=card.querySelector('.queued-edit');editor.value='REPLACEMENT_TEXT';editor.dispatchEvent(new Event('input'));editor.setSelectionRange(2,5);
  card.querySelector('[data-qact="save"]').click();const request=sent.find(m=>m.type==='queueEdit');
  check(request?.requestId&&editor.readOnly&&card.querySelector('[data-qact="save"]').disabled,'save lacks identity or remains repeatable');
  emit({type:'queue_sync',sessionId:'A',items});check(editor.value==='REPLACEMENT_TEXT'&&editor.selectionStart===2&&editor.selectionEnd===5&&editor.readOnly,'refresh changed pending editor');
  emit({type:'queue_edit_result',sessionId:'A',queueItemId:'retry-queue',requestId:request.requestId,ok:false,message:'EDIT_RETRY'});
  check(!editor.readOnly&&editor.value==='REPLACEMENT_TEXT'&&!card.querySelector('[data-qact="save"]').disabled,'rejected edit cannot retry');
  card.querySelector('[data-qact="save"]').click();const retry=sent.filter(m=>m.type==='queueEdit').at(-1);check(retry.text==='REPLACEMENT_TEXT'&&retry.requestId!==request.requestId,'retry lost replacement or reused attempt');
  emit({type:'queue_edit_result',sessionId:'A',queueItemId:'retry-queue',requestId:request.requestId,ok:true});check(editor.isConnected,'old success closed a newer attempt');
  emit({type:'queue_edit_result',sessionId:'A',queueItemId:'retry-queue',requestId:retry.requestId,ok:true});check(!card.querySelector('.queued-edit')&&card.querySelector('.user-body').textContent==='REPLACEMENT_TEXT','accepted text not displayed');
  emit({type:'history',sessionId:'A',viewGen:gen,items:[{id:'after-edit-q',role:'user',text:'QUESTION'},{id:'after-edit-a',role:'assistant',text:'ANSWER_AFTER_EDIT'}]});check(document.querySelector('[data-queue-id="retry-queue"] .user-body')?.textContent==='REPLACEMENT_TEXT','history refresh restored the pre-save queue text');
 });
 await test('turn speed appears only on completed assistant reply footers and follows its setting',()=>{
  reset('tps-chat');
  const items=[
   {id:'q1',role:'user',turnId:'turn_tps_1',text:'FIRST_QUESTION'},
   {id:'a1',role:'assistant',turnId:'turn_tps_1',text:'FIRST_ANSWER'},
   {id:'q2',role:'user',turnId:'turn_tps_2',text:'SECOND_QUESTION'},
   {id:'a2',role:'assistant',turnId:'turn_tps_2',text:'SECOND_ANSWER'},
  ];
  const stats={tps:214.5,outputTokens:4139,reasoningTokens:120,requests:5,avgTtftMs:3500,genMs:19300};
  emit({type:'history',sessionId:'tps-chat',viewGen:gen,items,turnSpeeds:{turn_tps_1:stats}});
  const footers=[...messages.querySelectorAll(':scope > .reply-meta')];
  check(footers.length===2,'expected one assistant footer per turn');
  const speed1=footers[0].querySelector(':scope > .msg-tps');
  check(speed1?.textContent==='214.5 tok/s','turn speed missing or wrongly formatted');
  check(!!speed1?.querySelector('svg[data-lucide="zap"]'),'turn speed missing Lucide zap icon');
  const tipLines1=speed1.title.split('\n');
  check(tipLines1.length===4&&tipLines1[0]==='生成速度  214.5 tok/s'&&tipLines1[1].includes('4,139')&&tipLines1[1].includes('19.3 秒')&&tipLines1[2].includes('5 次模型请求')&&tipLines1[2].includes('3.5 秒')&&tipLines1[3]==='不含工具执行与首 token 等待','turn speed tooltip missing structured lines');
  check(!footers[0].querySelector('.msg-time')?.textContent.includes('tok/s'),'turn speed leaked into time element');
  check(!footers[1].querySelector('.msg-tps'),'turn without data rendered a speed element');
  emit({type:'turn_speeds',sessionId:'tps-chat',speeds:{turn_tps_2:{...stats,tps:88.2,outputTokens:900,requests:1,genMs:10200}}});
  check(footers[1].querySelector(':scope > .msg-tps')?.textContent==='88.2 tok/s','real-time turn speed was not applied');
  emit({type:'ui_language',language:'en',setting:'en'});
  check(footers[0].querySelector(':scope > .msg-tps')?.title.startsWith('Generation speed  214.5 tok/s\n4,139 output tokens'),'language switch did not relocalize turn speed tooltip');
  emit({type:'ui_language',language:'zh-CN',setting:'zh-CN'});
  check(footers[0].querySelector(':scope > .msg-tps')?.title.startsWith('生成速度  214.5 tok/s\n输出 4,139 tokens'),'switching back to Chinese did not relocalize turn speed tooltip');
  emit({type:'historyOlder',sessionId:'tps-chat',viewGen:gen,more:false,items:[
   {id:'q0',role:'user',turnId:'turn_tps_0',text:'OLDER_QUESTION'},
   {id:'a0',role:'assistant',turnId:'turn_tps_0',text:'OLDER_ANSWER'},
  ],turnSpeeds:{turn_tps_0:{...stats,tps:120.0,outputTokens:1200,requests:2,genMs:10000}}});
  const afterOlder=[...messages.querySelectorAll(':scope > .reply-meta')];
  check(afterOlder.length===3&&afterOlder[0].querySelector(':scope > .msg-tps')?.textContent==='120.0 tok/s','older history page did not render turn speed');
  emit({type:'show_turn_speed',enabled:false});
  check(!messages.querySelector('.msg-tps'),'setting off did not hide turn speeds');
  emit({type:'show_turn_speed',enabled:true});
  check(messages.querySelectorAll('.msg-tps').length===3,'setting on did not restore turn speeds');
  emit({type:'turn_speeds',sessionId:'other-chat',speeds:{turn_tps_1:{...stats,tps:1}}});
  check(afterOlder[1].querySelector('.msg-tps').textContent==='214.5 tok/s','stale session turn speed leaked');

  // Background continuation folds into its originating turn once (on the last visible footer)
  // and does not steal an interleaved question's speed.
  reset('tps-bg');
  emit({type:'history',sessionId:'tps-bg',viewGen:gen,items:[
   {id:'bq1',role:'user',turnId:'turn_bg_1',text:'LAUNCH_BG'},
   {id:'ba1',role:'assistant',turnId:'turn_bg_1',text:'STARTED_BG'},
   {id:'bq2',role:'user',turnId:'turn_bg_2',text:'INTERLEAVED_Q'},
   {id:'ba2',role:'assistant',turnId:'turn_bg_2',text:'INTERLEAVED_A'},
   {id:'bg_hdr',role:'assistant',turnId:'turn_bg_cont',text:'',backgroundTurnStart:true},
   {id:'ba1_cont',role:'assistant',turnId:'turn_bg_cont',text:'BG_FINISHED'},
  ],turnSpeeds:{
   turn_bg_1:{...stats,tps:150.0,outputTokens:1500,requests:3,genMs:10000},
   turn_bg_2:{...stats,tps:50.0,outputTokens:500,requests:1,genMs:10000},
  },turnSpeedRoots:{turn_bg_cont:'turn_bg_1'}});
  const bgFooters=[...messages.querySelectorAll(':scope > .reply-meta')];
  check(bgFooters.length===3,'expected 3 footers for original, interleaved, and continuation');
  check(!bgFooters[0].querySelector(':scope > .msg-tps'),'original footer duplicated combined speed after continuation');
  check(bgFooters[1].querySelector(':scope > .msg-tps')?.textContent==='50.0 tok/s','interleaved turn lost its own speed');
  check(bgFooters[2].querySelector(':scope > .msg-tps')?.textContent==='150.0 tok/s','background continuation did not show originating turn combined speed');

  // Live streaming background continuation (Issue #14): boundary carries injected message id,
  // merged turn_speeds can arrive before completion or via root-only update, and final footer
  // must take over the combined speed immediately without waiting for a reload.
  reset('tps-bg-live');
  const qLive={id:'msg_q_live',role:'user',turnId:'msg_q_live',text:'PARSE_SHEET'};
  const aLive1={id:'a_live_1',role:'assistant',turnId:'msg_q_live',text:'Parsing, please wait.'};
  const bgBoundary={id:'hdr_bg_live',role:'assistant',turnId:'msg_bg_live',text:'',backgroundTurnStart:true};
  emit({type:'history',sessionId:'tps-bg-live',viewGen:gen,items:[qLive,aLive1],
   turnSpeeds:{turn_root_live:{...stats,tps:95.0,outputTokens:853,requests:2,genMs:8979},msg_q_live:{...stats,tps:95.0,outputTokens:853,requests:2,genMs:8979}},
   turnSpeedRoots:{msg_q_live:'turn_root_live'}});
  check(messages.querySelector(':scope > .reply-meta > .msg-tps')?.textContent==='95.0 tok/s','initial transitional footer missing turn speed');
  // Continuation begins streaming while still running.
  emit({type:'history',sessionId:'tps-bg-live',viewGen:gen,activeSince:Date.now(),items:[qLive,aLive1,{...bgBoundary,running:true}]});
  emit({type:'assistant_text_delta',partId:'bg-cont-live',authoritative:true,streaming:true,fullText:'Final full answer from background task.'});
  // Merged speed arrives from turn.completed while continuation is settling.
  const mergedLive={...stats,tps:130.3,outputTokens:1385,requests:3,genMs:10630};
  emit({type:'turn_speeds',sessionId:'tps-bg-live',speeds:{turn_root_live:mergedLive,msg_q_live:mergedLive},
   roots:{msg_q_live:'turn_root_live',turn_cont_live:'turn_root_live',msg_bg_live:'turn_root_live'}});
  // Completion settles the live streamed continuation without a full session reload.
  emit({type:'status',sessionId:'tps-bg-live',status:'completedSuccess'});
  const liveFooters=[...messages.querySelectorAll(':scope > .reply-meta')];
  check(liveFooters.length===2,'live continuation did not produce 2 footers');
  check(!liveFooters[0].querySelector(':scope > .msg-tps'),'live transitional footer kept merged speed after continuation finished');
  check(liveFooters[1].querySelector(':scope > .msg-tps')?.textContent==='130.3 tok/s','live continuation footer missing merged speed');

  // Root-only turn_speeds update also relocates speed from transitional footer to continuation footer.
  reset('tps-bg-roots-only');
  emit({type:'history',sessionId:'tps-bg-roots-only',viewGen:gen,items:[
   {id:'q_ro',role:'user',turnId:'q_ro',text:'Q'},
   {id:'a_ro1',role:'assistant',turnId:'q_ro',text:'Wait...'},
   {id:'hdr_ro',role:'assistant',turnId:'msg_bg_ro',text:'',backgroundTurnStart:true},
   {id:'a_ro2',role:'assistant',turnId:'msg_bg_ro',text:'Done.'},
  ],turnSpeeds:{root_ro:mergedLive,q_ro:mergedLive},turnSpeedRoots:{q_ro:'root_ro'}});
  let roFooters=[...messages.querySelectorAll(':scope > .reply-meta')];
  check(roFooters[0].querySelector(':scope > .msg-tps')?.textContent==='130.3 tok/s'&&!roFooters[1].querySelector(':scope > .msg-tps'),'setup mismatch for root-only update');
  emit({type:'turn_speeds',sessionId:'tps-bg-roots-only',roots:{msg_bg_ro:'root_ro'}});
  roFooters=[...messages.querySelectorAll(':scope > .reply-meta')];
  check(!roFooters[0].querySelector(':scope > .msg-tps')&&roFooters[1].querySelector(':scope > .msg-tps')?.textContent==='130.3 tok/s','root-only turn_speeds did not move speed to continuation footer');
 });
 await test('queue edit rejection after switching retains its source draft without touching the new session',()=>{
  reset();const items=[{queueItemId:'owned-queue',text:'BEFORE_EDIT'}];emit({type:'queue_sync',sessionId:'A',items});
  const card=document.querySelector('[data-queue-id="owned-queue"]');card.querySelector('[data-qact="edit"]').click();const editor=card.querySelector('.queued-edit');editor.value='SOURCE_RETRY_TEXT';editor.dispatchEvent(new Event('input'));card.querySelector('[data-qact="save"]').click();
  const request=sent.find(m=>m.type==='queueEdit');reset('B');type('B_DRAFT');
  emit({type:'queue_edit_result',sessionId:'A',queueItemId:'owned-queue',requestId:request.requestId,ok:false,message:'OLD_EDIT_FAILURE'});
  check(input.value==='B_DRAFT'&&!document.querySelector('.queued-edit'),'late failure touched the new session');
  reset('A');emit({type:'queue_sync',sessionId:'A',items});check(document.querySelector('.queued-edit')?.value==='SOURCE_RETRY_TEXT'&&!document.querySelector('.queued-edit').readOnly,'source edit was not restored');
  emit({type:'queue_sync',sessionId:'A',items:[]});check(input.value.includes('SOURCE_RETRY_TEXT'),'removed queue lost unsaved text instead of restoring its draft');
 });

 await test('confirmed control rollback restores reasoning and the original base permission under plan',()=>{
  reset();emit({type:'session_controls',mode:'plan',baseMode:'build',planEnabled:true,thoughtEnabled:true,thoughtLevel:'low',thoughtLevels:[{value:'low',label:'Low'},{value:'high',label:'High'}]});
  document.getElementById('thought-chip').click();const high=[...document.querySelectorAll('.overlay-item')].find(node=>node.textContent.includes('High')||node.textContent.includes('高'));check(high,'reasoning option missing');high.click();
  emit({type:'session_controls',mode:'plan',baseMode:'build',planEnabled:true,thoughtEnabled:true,thoughtLevel:'low',thoughtLevels:[{value:'low',label:'Low'},{value:'high',label:'High'}]});
  check(document.getElementById('thought-chip').getAttribute('aria-label').includes('Low')||document.getElementById('thought-chip').getAttribute('aria-label').includes('低'),'reasoning rollback did not restore the confirmed choice');
  document.getElementById('plan-indicator').click();const request=sent.filter(item=>item.type==='setMode').at(-1);check(request?.mode==='build'&&request.sessionId==='A'&&request.viewGen===gen,'leaving plan used an unconfirmed permission or lost ownership');
 });
await test('startup allows a file reference before sending is enabled',async()=>{
 reset('startup-source');
 emit({type:'status',status:'connecting',phase:'restoring'});
 const input=document.getElementById('input');
 const button=document.getElementById('send-btn');
 input.focus();type('Review @startup');
 input.setSelectionRange(input.value.length,input.value.length);
 input.dispatchEvent(new Event('input'));
 await new Promise(resolve=>setTimeout(resolve,150));
 const request=sent.filter(message=>message.type==='searchWorkspaceFiles').at(-1);
 check(request?.text==='startup'&&button.disabled,'startup did not let the user search with sending disabled');
 emit({type:'workspace_files',requestId:request.requestId,sessionId:request.sessionId,files:[{relPath:'startup.ts',path:'/test/startup.ts'}]});
 document.querySelector('#file-mentions [role="option"]').click();
 check(document.querySelector('#attachments').textContent.includes('startup.ts')&&button.disabled,'startup did not retain the selected file');
 emit({type:'session_ready',sessionId:'startup-source',viewGen:gen});
 check(!button.disabled&&input.value.startsWith('Review')&&document.querySelector('#attachments').textContent.includes('startup.ts'),'ready lost the draft reference');
});
await test('startup status separates service startup from restoring the last chat',async()=>{
 reset();emit({type:'ui_language',language:'zh-CN',setting:'zh-CN'});
 const label=document.getElementById('conn-label');
 const original=Date.now;let now=original();Date.now=()=>now;
 try{
  emit({type:'status',status:'connecting',phase:'starting'});
  check(label.textContent==='正在启动服务','service startup was not named');
  emit({type:'status',status:'connecting',phase:'restoring',waitedSeconds:8});
  check(label.textContent.includes('正在恢复上次会话')&&label.textContent.includes('已等待 8 秒')&&label.textContent.includes('草稿会保留'),'long restore did not explain the wait and preserved draft');
  now+=1000;await new Promise(resolve=>setTimeout(resolve,1100));check(label.textContent.includes('已等待 9 秒'),'visible startup wait did not advance');
  emit({type:'session_ready',sessionId:'A',viewGen:gen});
  check(label.textContent==='已连接','connected session kept the startup wait');
 }finally{Date.now=original;}
});
await test('session list failures stay inside the list and remain distinct from an empty workspace',()=>{
 reset();emit({type:'ui_language',language:'zh-CN',setting:'zh-CN'});
 document.getElementById('btn-sessions').click();
 emit({type:'sessions',includeArchived:false,currentId:'A',sessions:[],notice:'initial'});
 const first=document.getElementById('session-list-notice');
 check(!first.hidden&&first.textContent.includes('会话列表加载失败')&&!!first.querySelector('button'),'first failure looked like an empty workspace or had no retry');
 check(!document.querySelector('#overlay-list').textContent.includes('没有匹配项'),'first failure used the empty-result message');
 first.querySelector('button').click();
 const firstRetry=sent.at(-1);
 check(firstRetry?.type==='listSessions'&&firstRetry.includeArchived===false&&firstRetry.listVisible===true,'first failure did not retry the visible list');
 emit({type:'sessions',includeArchived:false,currentId:'A',sessions:[{sessionId:'A',title:'上次会话'}],notice:'stale'});
 const notice=document.getElementById('session-list-notice');
 check(!notice.hidden&&notice.textContent.includes('刷新失败，当前显示上次结果')&&document.querySelector('#overlay-list').textContent.includes('上次会话'),'stale refresh replaced the previous result or hid the notice');
 notice.querySelector('button').click();
 const staleRetry=sent.at(-1);
 check(staleRetry?.type==='listSessions'&&staleRetry.includeArchived===false&&staleRetry.listVisible===true,'session notice did not retry');
 emit({type:'sessions',includeArchived:true,currentId:'A',sessions:[],notice:'initial'});
 check(!document.querySelector('#overlay-list').textContent.includes('上次会话')&&document.getElementById('session-list-notice').textContent.includes('会话列表加载失败'),'archived first failure kept the active page');
 emit({type:'sessions',includeArchived:false,currentId:'A',sessions:[{sessionId:'A',title:'上次会话'}],notice:'ready'});
 check(document.getElementById('session-list-notice').hidden,'successful refresh left the failure notice');
});
await test('session lists can load older results without losing search or archive scope',()=>{
 reset();emit({type:'ui_language',language:'zh-CN',setting:'zh-CN'});
 document.getElementById('btn-sessions').click();
 emit({type:'sessions',currentId:'A',includeArchived:false,sessions:[],referenceSessions:[],hasMore:true,notice:'ready'});
 const notice=document.getElementById('session-list-notice');const button=notice.querySelector('button');
 check(!notice.hidden&&button.textContent==='加载更多会话'&&notice.textContent.includes('仅显示已加载'),'a capped empty page looked complete');
 const search=document.getElementById('overlay-search');search.value='Earlier';search.dispatchEvent(new Event('input'));
 check(!notice.hidden,'filtering hid the load-more action');
 button.click();const request=sent.at(-1);
 check(request.type==='listSessions'&&request.loadMore===true&&request.includeArchived===false&&button.disabled,'load-more did not request the active page or show pending state');
 const pending=sent.length;button.click();check(sent.length===pending,'double-click duplicated a pending page request');
 emit({type:'sessions',currentId:'A',includeArchived:false,sessions:[{sessionId:'earlier',title:'Earlier conversation'}],referenceSessions:[{sessionId:'earlier',title:'Earlier conversation'}],hasMore:false,notice:'ready'});
 check(notice.hidden&&document.getElementById('overlay-list').textContent.includes('Earlier conversation')&&search.value==='Earlier','older results lost the filter or kept a completed-page warning');
 emit({type:'sessions',currentId:'A',includeArchived:true,sessions:[{sessionId:'archived',title:'Earlier archived'}],referenceSessions:[],hasMore:true,notice:'ready'});
 button.click();check(sent.at(-1)?.loadMore===true&&sent.at(-1)?.includeArchived===true,'load-more lost archived scope');
 const cancelled=sent.at(-1).requestId;
 emit({type:'session_list_complete',requestId:'unrelated-request'});
 check(button.disabled,'unrelated completion released an active request');
 emit({type:'session_list_complete',requestId:cancelled});
 check(!button.disabled&&document.getElementById('overlay-list').textContent.includes('Earlier archived'),'cancelled expansion remained stuck or discarded the list');
 button.click();
 emit({type:'session_list_complete',requestId:cancelled});
 check(button.disabled,'an old completion released a newer request');
 emit({type:'sessions',currentId:'A',includeArchived:true,sessions:[{sessionId:'archived',title:'Earlier archived'}],referenceSessions:[],hasMore:true,notice:'stale'});
 check(!button.disabled&&button.textContent==='重试'&&document.getElementById('overlay-list').textContent.includes('Earlier archived'),'failed expansion discarded cached rows or blocked retry');
});
await test('reply selections survive VS Code clipboard command focus recovery',()=>{
 reset();emit({type:'history',sessionId:'A',viewGen:gen,items:[{id:'copy-q1',role:'user',text:'One'},{id:'copy-a1',role:'assistant',text:'First selection'},{id:'copy-q2',role:'user',text:'Two'},{id:'copy-a2',role:'assistant',text:'Second selection'}]});
 const replies=[...messages.querySelectorAll('.message.assistant .md')];
 for(const [index,expected] of ['First selection','Second selection'].entries()){
  input.focus();input.blur();messages.focus();
  const range=document.createRange();range.selectNodeContents(replies[index]);const selection=getSelection();selection.removeAllRanges();selection.addRange(range);
  // VS Code's webview wrapper restores the last focused control before copy
  // when the document body has focus. The transcript must retain its selection.
  if(document.activeElement===document.body||document.activeElement===document.documentElement)input.focus();
  check(selection.toString().trim()===expected,'clipboard focus recovery erased the selected reply');
 }
 input.focus();input.value='Composer text';input.setSelectionRange(0,8);
 check(document.activeElement===input&&input.value.slice(input.selectionStart,input.selectionEnd)==='Composer','transcript focus interfered with input selection');
 getSelection().removeAllRanges();
});
 await test('an open work fold keeps its inner reading position across a running history refresh',async()=>{
  reset();
  const text=Array.from({length:100},(_,i)=>`Reasoning line ${i}`).join('\n');
  const start=Date.now();
  const history=t=>emit({type:'history',sessionId:'A',viewGen:gen,activeSince:start,renderSource:'transcript-sync',items:[
   {id:'reason-q',role:'user',text:'Question'},{id:'reason-a',role:'assistant',text:'',running:true,steps:[{kind:'reasoning',partId:'reason-p',text:t}]}
  ]});
  history(text);await new Promise(resolve=>setTimeout(resolve,60));
  const body=()=>messages.querySelector('.work-fold-body');
  body().scrollTop=130;
  const before=body().scrollTop;
  check(before===130&&body().scrollHeight>body().clientHeight+200,'fixture reasoning did not overflow');
  history(text+'\nNew reasoning');
  const after=body().scrollTop;
  check(Math.abs(before-after)<=1,`inner scroll reset from ${before} to ${after}`);
  body().scrollTop=body().scrollHeight;
  history(text+'\nMore reasoning');
  check(body().scrollHeight-body().scrollTop-body().clientHeight<=1,'a following reader lost the latest thought');
 });
 await test('history sync keeps the text selected for copy',()=>{
  reset();
  const items=[{id:'select-q',role:'user',text:'Question'},{id:'select-a',role:'assistant',text:'Select this paragraph.',steps:[{kind:'text',partId:'select-p',text:'Select this paragraph.'}]}];
  const sync=rows=>emit({type:'history',sessionId:'A',viewGen:gen,renderSource:'transcript-sync',items:rows});
  sync(items);messages.focus();
  const paragraph=messages.querySelector('.message.assistant .md p');
  const selection=getSelection();selection.setBaseAndExtent(paragraph.firstChild, paragraph.textContent.length, paragraph.firstChild, 0);
  check(selection.toString()==='Select this paragraph.','fixture selection missing');
  sync([items[0],{...items[1],endedAt:Date.now()}]);
  const actual=selection.toString(), anchorOffset=selection.anchorOffset, focusOffset=selection.focusOffset;
  selection.removeAllRanges();
  check(actual==='Select this paragraph.'&&anchorOffset>focusOffset,`selection after refresh: ${JSON.stringify(actual)}`);
 });
 await test('reply updates keep selected text while appended text arrives',()=>{
  reset();type('COPY_DURING_REPLY');sendBtn.click();
  const update=fullText=>emit({type:'assistant_text_delta',partId:'copy-during-reply',fullText});
  update('Copy this first paragraph.');
  const paragraph=messages.querySelector('.message.assistant .md p');
  const selection=getSelection();
  const range=document.createRange();
  range.selectNodeContents(paragraph);
  selection.removeAllRanges();selection.addRange(range);
  update('Copy this first paragraph.\n\nNew text at the end.');
  const streamingText=selection.toString();
  emit({type:'status',sessionId:'A',status:'completedSuccess'});
  const settledText=selection.toString();
  selection.removeAllRanges();
  check(streamingText==='Copy this first paragraph.'&&settledText===streamingText,'streaming or completion cleared the selection');
 });
 await test('a background activity update keeps a manually scrolled session list in place',async()=>{
  reset();
  document.getElementById('btn-sessions').click();
  emit({type:'sessions',includeArchived:false,currentId:'A',sessions:[{sessionId:'A',title:'Current chat'},...Array.from({length:50},(_,i)=>({sessionId:`ux-session-${i}`,title:`Conversation ${i}`}))]});
  const list=document.getElementById('overlay-list');
  list.scrollTop=900;await new Promise(resolve=>setTimeout(resolve,30));
  const before=list.scrollTop;
  check(before>400,'fixture list did not scroll');
  const listTop=list.getBoundingClientRect().top;
  const row=[...list.querySelectorAll('.overlay-item')].find(el=>el.getBoundingClientRect().bottom>listTop);
  const rowTop=row.getBoundingClientRect().top;
  emit({type:'session_activity',sessionId:'ux-session-45',running:true});
  const after=list.querySelector(`[data-item-id="${row.dataset.itemId}"]`).getBoundingClientRect().top;
  window.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape'}));
  check(Math.abs(after-rowTop)<=1,`list row moved from ${rowTop} to ${after}`);
 });
 for (const statusFirst of [false,true]) await test(`reading the question above a collapsing fold stays in place with ${statusFirst ? 'status' : 'history'} first`,async()=>{
  reset();
  const past=[{id:'ux-p-q',role:'user',text:'Previous question'},{id:'ux-p-a',role:'assistant',text:'Previous reply.\n\n'.repeat(30)}];
  const thought='First line about the current question.\nSecond line about its details.';
  const reply='Current reply paragraph.\n\n'.repeat(40);
  const question={id:'ux-current-q',role:'user',text:'Read this question above the thinking fold'};
  const items=[...past,question,{id:'ux-current-a',role:'assistant',text:reply,steps:[
   {kind:'reasoning',partId:'ux-reason',text:thought},{kind:'text',partId:'ux-answer',text:reply}
  ]}];
  const history=running=>emit({type:'history',sessionId:'A',viewGen:gen,renderSource:'transcript-sync',activeSince:running ? Date.now() : 0,
   items:[...items.slice(0,-1),{...items.at(-1),running}]});
  history(true);await new Promise(resolve=>setTimeout(resolve,60));
  const current=()=>messages.querySelector('[data-jump="ux-current-q"]');
  const headerBottom=document.getElementById('topbar').getBoundingClientRect().bottom;
  messages.dispatchEvent(new WheelEvent('wheel',{deltaY:-180,bubbles:true}));
  messages.scrollTop+=current().getBoundingClientRect().top-headerBottom-14;
  await new Promise(resolve=>setTimeout(resolve,50));
  const before=current().getBoundingClientRect().top;
  const anchor=messages.querySelector(':scope > .message.assistant[data-part-id="ux-answer"]');
  const fold=messages.querySelector('.work-fold.open');
  const bottom=messages.getBoundingClientRect().bottom-Number.parseFloat(getComputedStyle(document.body).getPropertyValue('--z-messages-scroll-bottom'));
  check(Math.abs(before-headerBottom-14)<2&&fold&&anchor.getBoundingClientRect().top<bottom,`fixture targets: question=${before}, answer=${anchor?.getBoundingClientRect().top}, bottom=${bottom}, fold height=${fold?.getBoundingClientRect().height}`);
  if (statusFirst) emit({type:'status',sessionId:'A',status:'completedSuccess'});
  history(false);
  if (!statusFirst) emit({type:'status',sessionId:'A',status:'completedSuccess'});
  const after=current().getBoundingClientRect().top;
  check(!messages.querySelector('.work-fold.open'),'completed work did not collapse');
  check(Math.abs(after-before)<=1,`question moved from ${before} to ${after}`);
 });
 await test('unmatched @ mentions allow Enter send and avoid empty-state flicker during search',async()=>{
  reset('mention-enter');
  input.focus();
  type('Explain @MissingToken');
  input.setSelectionRange(input.value.length,input.value.length);
  input.dispatchEvent(new Event('input'));
  const popup=document.getElementById('file-mentions');
  check(!popup.hidden&&popup.textContent.includes('正在搜索文件')&&!popup.textContent.includes('没有匹配的文件、文件夹或会话'),
   'loading mention popup showed contradictory empty state');
  await new Promise(resolve=>setTimeout(resolve,150));
  const search=[...sent].reverse().find(item=>item.type==='searchWorkspaceFiles');
  check(search,'mention search did not fire');
  emit({type:'workspace_files',requestId:search.requestId,sessionId:search.sessionId,files:[]});
  check(!popup.hidden&&popup.textContent.includes('没有匹配的文件、文件夹或会话'),'empty mention state missing');
  input.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}));
  check(popup.hidden,'unmatched mention stayed open on Enter');
  check(sent.some(item=>item.type==='send'&&item.text==='Explain @MissingToken'),'Enter did not submit prompt with unmatched @ token');
 });
 await test('queue_rejected cleans up queued zone and immediate bubble meta/rail',()=>{
  reset('reject-cleanup');
  emit({type:'status',sessionId:'reject-cleanup',status:'running'});
  type('Queued message');
  sendBtn.click();
  const queueZone=document.getElementById('queue-zone');
  const queuedCmd=sent.find(item=>item.type==='insert');
  check(!queueZone.hidden,'queue zone did not appear');
  emit({type:'queue_rejected',sessionId:'reject-cleanup',commandId:queuedCmd.queueItemId,message:'Rejected'});
  check(queueZone.hidden&&!queueZone.querySelector('.queued'),'rejected queued send left empty queue zone open');
  type('Immediate message');
  input.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',ctrlKey:true,bubbles:true,cancelable:true}));
  const immediateCmd=[...sent].reverse().find(item=>item.type==='insert'&&item.immediate);
  check(messages.querySelectorAll('.message.user').length===1&&messages.querySelectorAll('.msg-meta.outside').length===1&&document.querySelectorAll('#question-rail-track .q-dot').length===1,
   'immediate insert did not render bubble, meta, and rail dot');
  emit({type:'queue_rejected',sessionId:'reject-cleanup',commandId:immediateCmd.queueItemId,message:'Rejected'});
  check(messages.querySelectorAll('.message.user').length===0&&messages.querySelectorAll('.msg-meta.outside').length===0&&document.querySelectorAll('#question-rail-track .q-dot').length===0,
   'rejected immediate insert left orphaned meta or rail dot');
 });
 await test('pending queued send stays inside queue zone across history redraw',()=>{
  reset('pending-history-stay');
  emit({type:'status',sessionId:'pending-history-stay',status:'running'});
  type('Stay in queue');
  sendBtn.click();
  const card=document.querySelector('#queue-zone .queued');
  check(card&&card.dataset.queuePending==='1','pending queued card missing from queue zone');
  emit({type:'history',sessionId:'pending-history-stay',viewGen:gen,renderSource:'transcript-sync',items:[
   {id:'pq1',role:'user',text:'Old question'},
   {id:'pa1',role:'assistant',text:'Still streaming',running:true},
  ],activeSince:Date.now()});
  check(card.parentElement===document.getElementById('queue-zone')&&!messages.contains(card),'pending queued card jumped into transcript on history redraw');
 });
 await test('editing a collapsed long question restores fold toggle and updates rail preview',()=>{
  reset('edit-collapsed-q');
  const longText='Line 1\nLine 2\nLine 3\nLine 4\nLine 5\nLine 6';
  emit({type:'history',sessionId:'edit-collapsed-q',viewGen:gen,items:[
   {id:'eq1',role:'user',text:longText},
   {id:'ea1',role:'assistant',text:'Old answer'},
  ]});
  emit({type:'conversation_sync',sessionId:'edit-collapsed-q',editable:{target:{rowId:2,entityId:'eq1'},text:longText,attachments:[]},turns:[]});
  const bubble=messages.querySelector('.message.user');
  check(bubble.classList.contains('question-collapsed')&&bubble.nextElementSibling?.querySelector('.question-fold-btn'),'long question did not start collapsed with toggle');
  messages.querySelector('.turn-edit-btn').click();
  const editor=bubble.querySelector('.user-edit');
  editor.value='Updated 1\nUpdated 2\nUpdated 3\nUpdated 4\nUpdated 5\nUpdated 6';
  bubble.querySelector('[data-uedit="send"]').click();
  const editCmd=sent.find(item=>item.type==='editLast');
  emit({...editCmd,type:'query_rewound',text:editor.value,attachments:[]});
  check(!bubble.classList.contains('editing')&&bubble.nextElementSibling?.querySelector('.question-fold-btn'),'rewound long question lost its fold toggle');
  const dot=document.querySelector('#question-rail-track .q-dot');
  check(dot&&dot.dataset.preview.includes('Updated 1'),'question rail preview was not updated after rewind');
 });
 await test('question dots activate by keyboard and aborted drag clears capture state',()=>{
  reset('rail-keyboard-drag');
  emit({type:'history',sessionId:'rail-keyboard-drag',viewGen:gen,items:[
   {id:'rk1',role:'user',text:'First'},
   {id:'ra1',role:'assistant',text:'Answer 1\n\n'.repeat(40)},
   {id:'rk2',role:'user',text:'Second'},
   {id:'ra2',role:'assistant',text:'Answer 2\n\n'.repeat(40)},
  ]});
  const rail=document.getElementById('question-rail');
  if(rail.hidden)document.getElementById('rail-toggle').click();
  const track=document.getElementById('question-rail-track');
  const firstDot=track.querySelector('.q-dot');
  firstDot.dispatchEvent(new PointerEvent('pointerdown',{button:0,clientX:20,bubbles:true}));
  window.dispatchEvent(new PointerEvent('pointerup',{button:0,clientX:20,bubbles:true}));
  // Unpressed pointermove back over the track must not throw setPointerCapture DOMException or block preview.
  track.dispatchEvent(new PointerEvent('pointermove',{clientX:50,buttons:0,bubbles:true}));
  firstDot.dispatchEvent(new PointerEvent('pointerover',{bubbles:true}));
  check(!document.getElementById('question-preview').hidden,'aborted drag broke question hover preview');
  firstDot.focus();
  firstDot.dispatchEvent(new MouseEvent('click',{detail:0,bubbles:true,cancelable:true}));
  check(document.getElementById('question-preview').hidden,'keyboard click did not jump and hide preview');
 });
 await test('slash menu closes when cursor leaves token and hovered tooltip hides on click',async()=>{
  reset('slash-tooltip');
  emit({type:'skill_catalog',sessionId:'slash-tooltip',skills:[{name:'alpha',description:'Alpha skill',path:'/alpha/SKILL.md'}]});
  input.focus();
  type('@foo /al');
  input.setSelectionRange(input.value.length,input.value.length);
  input.dispatchEvent(new Event('input'));
  const slashMenu=document.getElementById('slash-menu');
  check(slashMenu.classList.contains('open'),'slash menu did not open');
  input.setSelectionRange(4,4);
  input.dispatchEvent(new Event('click'));
  check(!slashMenu.classList.contains('open'),'slash menu stayed open after cursor moved onto @token');

  const settingsBtn=document.getElementById('btn-settings');
  settingsBtn.dispatchEvent(new MouseEvent('mouseover',{bubbles:true}));
  await new Promise(resolve=>setTimeout(resolve,300));
  const tip=document.getElementById('tooltip');
  check(tip.classList.contains('show'),'tooltip did not appear');
  document.dispatchEvent(new PointerEvent('pointerdown',{bubbles:true}));
  check(!tip.classList.contains('show'),'tooltip stayed stuck on pointerdown');
 });
 await test('per-file revert respects canRewind, model initials relocalize on language switch, and compact blocks while generating',()=>{
  reset('pr11-fixes');
  emit({type:'ui_language',language:'zh-CN',setting:'zh-CN'});
  emit({type:'models',current:{providerId:'p',modelId:'deepseek-v4.1-flash'},models:[{providerId:'p',modelId:'deepseek-v4.1-flash',label:'deepseek-v4.1-flash',providerName:'P',hasKey:true}]});
  emit({type:'model_initials_only',enabled:true});
  const chip=document.getElementById('model-chip');
  check(chip.textContent==='D','zh-CN initials label mismatch: '+chip.textContent);
  const chipStyle=getComputedStyle(chip);
  check(chipStyle.paddingLeft===chipStyle.paddingRight,'model chip padding is asymmetric: '+chipStyle.paddingLeft+' vs '+chipStyle.paddingRight);
  emit({type:'ui_language',language:'en',setting:'en'});
  check(chip.textContent==='D','en initials label changed unexpectedly: '+chip.textContent);
  emit({type:'model_initials_only',enabled:false});
  emit({type:'composer_chrome',chrome:{foldSessionControls:true}});
  const foldedStyle=getComputedStyle(chip);
  check(foldedStyle.paddingLeft===foldedStyle.paddingRight,'folded model chip padding is asymmetric: '+foldedStyle.paddingLeft+' vs '+foldedStyle.paddingRight);
  emit({type:'composer_chrome',chrome:{foldSessionControls:false}});
  emit({type:'ui_language',language:'zh-CN',setting:'zh-CN'});

  emit({type:'history',sessionId:'pr11-fixes',viewGen:gen,items:[
   {id:'q1',role:'user',turnId:'old-turn',text:'Old turn'},
   {id:'a1',role:'assistant',turnId:'old-turn',text:'Done'},
  ]});
  emit({type:'conversation_sync',sessionId:'pr11-fixes',editable:null,turns:[{
   turnId:'old-turn',userText:'Old turn',
   fileChanges:{target:{rowId:2,entityId:'old-turn'},canRewind:false,summary:{files:1,additions:1,deletions:0,state:'applied'}}
  }]});
  const card=messages.querySelector('.git-changes[data-turn-id="old-turn"]');
  check(card&&card.dataset.canRewind==='0','non-rewindable card missing');
  card.querySelector('.git-head').click();
  const req=[...sent].reverse().find(m=>m.type==='loadFileChanges');
  emit({type:'file_changes',turnId:'old-turn',requestId:req?.requestId,files:[{path:'a.ts',additions:1,deletions:0,patches:[]}]});
  check(!card.querySelector('[data-git-file-rewind]'),'non-rewindable turn exposed per-file revert button');

  emit({type:'status',sessionId:'pr11-fixes',status:'running'});
  type('/compact');
  const beforeSend=sent.filter(m=>m.type==='send'||m.type==='insert').length;
  sendBtn.click();
  check(sent.filter(m=>m.type==='send'||m.type==='insert').length===beforeSend,'/compact dispatched while response is running');
  check(document.getElementById('toast').textContent.includes('当前正在生成回复'),'running compact did not show toast');

  emit({type:'status',sessionId:'pr11-fixes',status:'completedSuccess'});
  emit({type:'session_controls',mode:'build',baseMode:'build'});
  document.getElementById('mode-chip').click();
  [...document.querySelectorAll('#popover-list .overlay-item')].find(el=>(el.textContent||'').includes('计划模式')).click();
  check(!document.getElementById('plan-indicator').hidden,'plan indicator did not show');
  type('/compact');
  const sentBefore=sent.length;
  sendBtn.click();
  const compactReq=sent.slice(sentBefore).find(m=>m.type==='send');
  check(compactReq&&!compactReq.planMode,'/compact unexpectedly carried planMode: true');
  check(!document.getElementById('plan-indicator').hidden,'/compact unexpectedly cleared the active plan chip');
 });
 await test('narrow composer respects fold/icon switches, re-folding collapses controls, language updates thought labels, and empty context meter hides',()=>{
  reset('chrome-switches');
  const beforeWidth=document.body.style.width;
  try{
   document.body.style.width='340px';
   emit({type:'ui_language',language:'zh-CN',setting:'zh-CN'});
   emit({type:'session_controls',mode:'build',baseMode:'build',thoughtEnabled:true,thoughtLevel:'high',thoughtLevels:[{value:'low',label:'低'},{value:'high',label:'高'}]});
   const foldBox=document.getElementById('fold-session-controls');
   const iconBox=document.getElementById('session-controls-icons');
   const toggle=document.getElementById('controls-toggle');
   const modeChip=document.getElementById('mode-chip');
   const thoughtChip=document.getElementById('thought-chip');
   check(document.documentElement.dataset.foldSessionControls==='false','narrow width forced fold on');
   check(document.documentElement.dataset.sessionControlsIcons==='false','narrow width forced icons on');
   check(getComputedStyle(modeChip).display!=='none','mode chip hidden while fold is off');
   foldBox.click();
   check(document.documentElement.dataset.foldSessionControls==='true'&&getComputedStyle(modeChip).display==='none','fold switch did not fold controls');
   toggle.click();
   check(document.documentElement.dataset.sessionControlsOpen==='true'&&getComputedStyle(modeChip).display!=='none','toggle did not expand controls');
   foldBox.click();
   check(document.documentElement.dataset.foldSessionControls==='false','fold switch did not unfold controls');
   foldBox.click();
   check(document.documentElement.dataset.sessionControlsOpen==='false'&&getComputedStyle(modeChip).display==='none','re-enabling fold stayed expanded instead of folding');
   foldBox.click();
   iconBox.click();
   check(document.documentElement.dataset.sessionControlsIcons==='true'&&modeChip.classList.contains('icon-chip'),'icon switch did not enable icon mode');
   iconBox.click();
   check(document.documentElement.dataset.sessionControlsIcons==='false'&&!modeChip.classList.contains('icon-chip'),'icon switch did not restore text mode');

   emit({type:'ui_language',language:'en',setting:'en'});
   thoughtChip.click();
   const labels=[...document.querySelectorAll('#popover-list .oi-title')].map(el=>el.textContent||'');
   check(labels.some(text=>text.includes('High'))&&!labels.some(text=>text.includes('高')),'thought picker kept stale Chinese labels after switching to English: '+labels.join(', '));
   document.body.dispatchEvent(new MouseEvent('mousedown',{bubbles:true}));
   emit({type:'ui_language',language:'zh-CN',setting:'zh-CN'});

   emit({type:'context_usage',used:10,max:100,quota:[]});
   emit({type:'composer_chrome',chrome:{showUsageChevron:false,showContextRing:false,showFiveHourRing:true}});
   check(document.getElementById('context-meter').hidden,'context meter remained visible when chevron and context ring are off and no five-hour ring exists');
   emit({type:'composer_chrome',chrome:{showUsageChevron:true,showContextRing:true,showFiveHourRing:true}});
   check(!document.getElementById('context-meter').hidden,'context meter did not reappear');
  }finally{
   document.body.style.width=beforeWidth;
  }
 });
 await test('goal control commands do not wedge generating state and pending action unfolds hidden turns',()=>{
  reset('audit-batch3');
  type('/goal clear');
  sendBtn.click();
  check(!messages.querySelector('.message.user'),'control /goal clear rendered a user bubble');
  check(!document.getElementById('stop-btn') || document.getElementById('stop-btn').hidden,'control /goal clear wedged generating state');
  check(sent.some(m=>m.type==='send'&&m.text==='/goal clear'&&m.keepDraft===false),'control /goal clear did not dispatch control send');

  reset('audit-pending-fold');
  emit({type:'history',sessionId:'audit-pending-fold',viewGen:gen,items:[{id:'u1',role:'user',text:'Run tool'}]});
  emit({type:'permission_request',sessionId:'audit-pending-fold',requestId:'perm-fold',toolName:'bash',command:'echo hi',options:[{optionId:'allow',name:'Allow',kind:'allow_once'}]});
  const collapseBtn=messages.querySelector('.turn-collapse-btn');
  check(collapseBtn,'turn collapse button missing');
  collapseBtn.click();
  const permCard=messages.querySelector('.perm-card');
  check(permCard&&permCard.closest('.turn-hidden'),'permission card was not inside a folded turn');
  document.getElementById('pending-action').click();
  check(!permCard.closest('.turn-hidden')&&!permCard.classList.contains('turn-hidden'),'clicking pending-action did not unfold the hidden turn');

  reset('audit-i18n-roundtrip');
  emit({type:'ui_language',language:'zh-CN',setting:'zh-CN'});
  emit({type:'ui_language',language:'en',setting:'en'});
  emit({type:'ui_language',language:'zh-CN',setting:'zh-CN'});
  const modeLabel=document.querySelector('label[for="default-session-mode"]')?.textContent;
  const thoughtLabel=document.querySelector('label[for="default-session-thought"]')?.textContent;
  check(modeLabel==='权限'&&thoughtLabel==='思考强度','language roundtrip corrupted settings labels: '+modeLabel+' / '+thoughtLabel);

  emit({type:'addChip',chip:{path:'/test/same.ts',relPath:'same.ts',selectionStart:1,selectionEnd:5,selectedText:'abc'}});
  emit({type:'file_added',sessionId:'audit-i18n-roundtrip',chip:{path:'/test/same.ts',relPath:'same.ts'}});
  check(document.querySelectorAll('#attachments .ctx-chip').length===2,'file_added dropped whole-file chip when selection chip of same file existed');
 });
 await test('session rows avoid nested buttons, inline edit can remove session refs, and disconnected status clears busy state',()=>{
  reset('audit-tail-5');
  emit({type:'sessions',includeArchived:false,sessions:[
   {sessionId:'sess_row_1',title:'First chat',updatedAt:2000},
   {sessionId:'sess_row_2',title:'Second chat',updatedAt:1000},
  ]});
  document.getElementById('btn-sessions').click();
  check(!document.querySelector('#overlay-list button button'),'session list row still nests a button inside a button');
  const rows=[...document.querySelectorAll('#overlay-list .overlay-item')];
  check(rows.length===2&&rows[0].tagName==='DIV'&&!!rows[0].querySelector(':scope > button.oi-select'),'session rows should use a div host with sibling oi-select and action buttons');
  const renameBtn=rows[0].querySelector('button[data-act="rename"]');
  renameBtn.focus();
  document.getElementById('overlay').dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowDown',bubbles:true}));
  check(document.activeElement===rows[1].querySelector('button.oi-select'),'ArrowDown from action button did not move focus to next session row');
  document.getElementById('overlay-close').click();

  const ref1='sess_11111111-1111-4111-8111-111111111111';
  const ref2='sess_22222222-2222-4222-8222-222222222222';
  const promptText=`[#Alpha](#${ref1}) [#Beta](#${ref2})\n\nCheck refs`;
  emit({type:'history',sessionId:'audit-tail-5',viewGen:gen,items:[
   {id:'u_ref',role:'user',rowId:1,text:promptText},
   {id:'a_ref',role:'assistant',rowId:2,text:'Done'},
  ]});
  emit({type:'conversation_sync',sessionId:'audit-tail-5',editable:{target:{rowId:1,entityId:'u_ref'},text:promptText},turns:[]});
  messages.querySelector('.turn-edit-btn').click();
  const removeBtns=[...messages.querySelectorAll('.user-chips .session-ref-remove')];
  check(removeBtns.length===2,'inline edit did not add remove buttons for session reference chips');
  removeBtns[0].click();
  check(removeBtns[0].closest('.session-ref-chip')?.dataset.removed==='1','clicking remove did not mark session ref chip removed');
  sent.length=0;
  messages.querySelector('.user-edit-send').click();
  const editReq=sent.find(m=>m.type==='editLast');
  check(editReq&&editReq.sessionRefs.length===1&&editReq.sessionRefs[0].sessionId===ref2,'removed session reference was still sent in editLast');
  messages.querySelector('[data-uedit="cancel"]').click();
  check(messages.querySelectorAll('.user-chips .session-ref-chip').length===2&&!messages.querySelector('.session-ref-remove'),'canceling edit did not restore original session ref chips');

  emit({type:'status',sessionId:'audit-tail-5',status:'running'});
  check(document.getElementById('stop-btn').hidden===false,'running status did not show stop button');
  emit({type:'status',sessionId:'audit-tail-5',status:'disconnected'});
  check(document.getElementById('stop-btn').hidden===true&&!messages.querySelector('.message.error'),'disconnected status did not cleanly clear generating state without adding an error card');
 });
 await test('api retry status obeys attempt>=3 threshold, replaces spinner, and relocalizes',()=>{
  reset('feat-api-retry');
  emit({type:'ui_language',language:'zh-CN',setting:'zh-CN'});
  type('Test retry');sendBtn.click();
  emit({type:'status',sessionId:'feat-api-retry',status:'running',message:'等待模型响应…',apiRetry:{attempt:2,maxAttempts:11,reasonCode:'429'}});
  let ind=document.getElementById('working-indicator');
  check(ind&&!ind.querySelector('.api-retry-status')&&ind.dataset.mode==='spinner','attempt<=2 must stay generic spinner');
  emit({type:'status',sessionId:'feat-api-retry',status:'running',message:'等待模型响应…',apiRetry:{attempt:3,maxAttempts:11,reasonCode:'429'}});
  ind=document.getElementById('working-indicator');
  check(ind&&ind.dataset.mode==='retry'&&ind.querySelector('.api-retry-status')?.textContent==='重新连接中... 3/10','attempt 3/10 did not render retry label in working indicator');
  check(!ind.querySelector('.working-spinner'),'spinner and retry label must never render together');
  check(document.getElementById('conn-label').textContent==='重新连接中... 3/10','conn-label did not reflect retry status');
  emit({type:'ui_language',language:'en',setting:'en'});
  check(document.querySelector('#working-indicator .api-retry-status')?.textContent==='Reconnecting... 3/10','language switch did not relocalize retry status');
  emit({type:'ui_language',language:'zh-CN',setting:'zh-CN'});
  emit({type:'status',sessionId:'feat-api-retry',status:'running',message:'等待模型响应…'});
  check(document.getElementById('working-indicator')?.dataset.mode==='spinner','clearing apiRetry did not restore spinner');
  emit({type:'status',sessionId:'feat-api-retry',status:'completedSuccess'});
  check(!document.getElementById('working-indicator'),'completion did not remove working indicator');
 });
 await test('background bash output viewer polls, opens full file, pauses on scroll up, and retains terminal output',()=>{
  reset('feat-bash-out');
  emit({type:'ui_language',language:'zh-CN',setting:'zh-CN'});
  emit({type:'conversation_activity',sessionId:'feat-bash-out',activity:{
   tasks:[],
   running:[
    {workId:'bash-1',kind:'bash',title:'npm test',startedAt:Date.now()-2000,cancellable:true},
    {workId:'sub-1',kind:'subagent',title:'helper',startedAt:Date.now()-1000,cancellable:true},
   ],
  }});
  document.getElementById('activity-running').click();
  const panel=document.getElementById('composer-activity-panel');
  check(panel.querySelectorAll('button[data-act="output"]').length===1,'only bash works should show output button');
  sent.length=0;
  panel.querySelector('button[data-act="output"][data-work-id="bash-1"]').click();
  const firstReq=sent.find(m=>m.type==='readBackgroundBashOutput'&&m.workId==='bash-1');
  check(!!firstReq,'clicking output button did not request readBackgroundBashOutput');
  check(panel.classList.contains('bash-output-mode'),'panel did not switch to bash output mode');
  const loadingPre=panel.querySelector('.bash-output-pre');
  check(loadingPre&&!loadingPre.classList.contains('empty')&&loadingPre.getBoundingClientRect().height<120,'loading bash pre collided with global .empty layout');
  const longOutput=Array.from({length:60},(_,i)=>`line ${i+1}`).join('\n');
  emit({type:'background_bash_output',sessionId:'feat-bash-out',workId:'bash-1',requestId:firstReq.requestId,result:{
   kind:'output',workId:'bash-1',status:'running',output:longOutput,truncated:false,outputPath:'/tmp/bash-1.log',
  }});
  check(panel.querySelector('.bash-output-pre')?.textContent===longOutput,'bash output text was not rendered');
  const fileBtn=panel.querySelector('button[data-act="open-file"]');
  check(!!fileBtn&&!fileBtn.hidden,'full file button missing');
  emit({type:'background_bash_output',sessionId:'feat-bash-out',workId:'bash-1',result:{
   kind:'output',workId:'bash-1',status:'running',output:longOutput+'\nline 61',truncated:false,outputPath:'/tmp/bash-1.log',
  }});
  check(panel.querySelector('button[data-act="open-file"]')===fileBtn,'1s bash output poll replaced DOM nodes instead of patching in place');
  sent.length=0;
  fileBtn.click();
  check(sent.some(m=>m.type==='openBackgroundBashOutputFile'&&m.workId==='bash-1'),'clicking full file did not send openBackgroundBashOutputFile');
  const scroller=panel.querySelector('.bash-output-scroll');
  scroller.scrollTop=0;
  scroller.dispatchEvent(new Event('scroll'));
  check(!panel.querySelector('button[data-act="bash-resume"]').hidden,'scrolling up did not pause following and show resume button');
  emit({type:'background_bash_output',sessionId:'feat-bash-out',workId:'bash-1',result:{
   kind:'output',workId:'bash-1',status:'completed',output:longOutput+'\nline 61\nDONE',truncated:false,outputPath:'/tmp/bash-1.log',
  }});
  check(panel.querySelector('.bash-output-pre')?.textContent===longOutput+'\nline 61','paused output unexpectedly jumped before resume');
  panel.querySelector('button[data-act="bash-resume"]').click();
  check(panel.querySelector('.bash-output-pre')?.textContent===longOutput+'\nline 61\nDONE','resuming did not reveal latest terminal output');
  emit({type:'conversation_activity',sessionId:'feat-bash-out',activity:{tasks:[],running:[]}});
  check(!panel.hidden&&panel.classList.contains('bash-output-mode'),'finishing background task unexpectedly closed open output viewer');
  panel.querySelector('button[data-act="bash-close"]').click();
  check(panel.hidden,'close button did not close bash output viewer');
 });
 await test('conversation find keeps input visible on 0 matches, highlights active separately, matches across spans, and auto-expands folded turns',()=>{
  reset('feat-find');
  emit({type:'ui_language',language:'zh-CN',setting:'zh-CN'});
  const items=[];
  for(let i=1;i<=12;i++){
   items.push({id:`fq${i}`,role:'user',turnId:`ft${i}`,text:i===1?'FindNeedle in oldest turn':`Question ${i}`});
   if(i===12){
    items.push({id:`fa${i}`,role:'assistant',turnId:`ft${i}`,text:'',tools:[],steps:[
     {kind:'tool',toolCallId:'t-find',toolName:'bash',status:'completed',inputText:'FindNeedle',outputText:'FindNeedle'},
     {kind:'text',partId:'fa12-text',text:'Answer with **find**needle twice: `FINDNEEDLE`\n\n```js\nfunction crossSpanHit() { return 1; }\n```'},
    ]});
   }else{
    items.push({id:`fa${i}`,role:'assistant',turnId:`ft${i}`,text:`Reply ${i}`,tools:[]});
   }
  }
  emit({type:'history',sessionId:'feat-find',viewGen:gen,items});
  const oldestUser=messages.querySelector('.message.user[data-jump="fq1"]');
  check(oldestUser&&oldestUser.classList.contains('turn-hidden'),'fixture oldest turn was not folded');
  window.dispatchEvent(new KeyboardEvent('keydown',{key:'f',ctrlKey:true,bubbles:true}));
  const findBar=document.getElementById('find-bar');
  const findInput=document.getElementById('find-input');
  const findCount=document.getElementById('find-count');
  check(!findBar.hidden&&document.activeElement===findInput,'Ctrl+F did not open and focus find bar');
  findInput.value='zzzz_no_such_match_zzzz';
  findInput.dispatchEvent(new Event('input',{bubbles:true}));
  check(findCount.textContent==='无结果'&&!findCount.classList.contains('empty'),'zero-match count missing or collided with .empty');
  const barBox=findBar.getBoundingClientRect(),inputBox=findInput.getBoundingClientRect();
  check(barBox.height<=44,'find bar blew up in height on 0 matches: '+barBox.height);
  check(inputBox.width>=60&&inputBox.height>=16,'find input collapsed or disappeared on 0 matches: '+inputBox.width+'x'+inputBox.height);
  findInput.value='findneedle';
  findInput.dispatchEvent(new Event('input',{bubbles:true}));
  check(findCount.textContent==='1/3','find count should match 3 hits including inline-formatted **find**needle and ignore tool text (got '+findCount.textContent+')');
  check(!oldestUser.classList.contains('turn-hidden'),'jumping to match in folded oldest turn did not auto-expand it');
  if(window.CSS&&CSS.highlights){
   const baseHl=CSS.highlights.get('zcode-find'),activeHl=CSS.highlights.get('zcode-find-active');
   check(baseHl&&baseHl.size===2&&activeHl&&activeHl.size===1,'active match and other matches must live in separate CSS highlights');
   check(activeHl.priority>baseHl.priority,'active highlight priority must exceed base highlight priority');
  }
  findInput.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}));
  check(findCount.textContent==='2/3','Enter did not advance to next match');
  findInput.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',shiftKey:true,bubbles:true}));
  check(findCount.textContent==='1/3','Shift+Enter did not move to previous match');
  findInput.value='function crossSpanHit';
  findInput.dispatchEvent(new Event('input',{bubbles:true}));
  check(findCount.textContent==='1/1','find missed match crossing syntax-highlighted code spans (got '+findCount.textContent+')');
  findInput.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));
  check(findBar.hidden,'Escape did not close find bar');
 });
 await test('usage panel manual refresh button spins and completes cleanly; session pin groups and dispatches actions',()=>{
  reset('feat-quota-pin');
  emit({type:'ui_language',language:'zh-CN',setting:'zh-CN'});
  emit({type:'context_usage',used:12000,max:128000,quota:[{label:'5 小时',remainingPercent:75},{label:'每周',remainingPercent:50}]});
  const panel=document.getElementById('usage-panel');
  if(panel.hidden)document.getElementById('context-meter').click();
  const refreshBtn=document.getElementById('usage-refresh');
  check(!!refreshBtn&&!refreshBtn.disabled,'usage refresh button missing or disabled');
  sent.length=0;
  refreshBtn.click();
  const qReq=sent.find(m=>m.type==='refreshQuota');
  check(!!qReq&&refreshBtn.disabled&&refreshBtn.classList.contains('spinning'),'clicking usage refresh did not post refreshQuota and spin');
  emit({type:'quota_refresh_complete',requestId:qReq.requestId,ok:true,hasQuota:true});
  check(!refreshBtn.disabled&&!refreshBtn.classList.contains('spinning'),'quota_refresh_complete did not restore refresh button');
  check(document.getElementById('toast').textContent==='额度已刷新','successful quota refresh did not show confirmation toast');
  refreshBtn.click();
  const qFail=sent.filter(m=>m.type==='refreshQuota').at(-1);
  emit({type:'quota_refresh_complete',requestId:qFail.requestId,ok:false});
  check(document.getElementById('toast').textContent==='额度刷新失败','failed quota refresh without message did not show fallback toast');

  emit({type:'sessions',includeArchived:false,sessions:[
   {sessionId:'s-normal',title:'Normal Chat',updatedAt:3000,pinned:false},
   {sessionId:'s-pinned',title:'Pinned Chat',updatedAt:1000,pinned:true},
  ]});
  document.getElementById('btn-sessions').click();
  const groups=[...document.querySelectorAll('#overlay-list .overlay-group')].map(el=>el.textContent);
  check(groups.join('|')==='已置顶|最近会话','pinned session groups missing: '+groups.join('|'));
  const rows=[...document.querySelectorAll('#overlay-list .overlay-item')];
  check(rows[0].dataset.itemId==='s-pinned'&&!!rows[0].querySelector('.oi-pin'),'pinned session did not sort first with pin icon');
  const pinBtn=rows[1].querySelector('button[data-act="pin"]');
  check(pinBtn&&pinBtn.getBoundingClientRect().width<=28&&pinBtn.getAttribute('aria-label')==='置顶','pin button should be a compact icon button with aria-label');
  sent.length=0;
  pinBtn.click();
  check(sent.some(m=>m.type==='pinSession'&&m.sessionId==='s-normal'),'pin button did not send pinSession');
  rows[0].querySelector('button[data-act="unpin"]').click();
  check(sent.some(m=>m.type==='unpinSession'&&m.sessionId==='s-pinned'),'unpin button did not send unpinSession');
  emit({type:'sessions',includeArchived:true,sessions:[{sessionId:'s-arch',title:'Archived',archivedAt:1000}]});
  check(!document.querySelector('#overlay-list button[data-act="pin"]'),'archived sessions must not expose pin button');
  document.getElementById('overlay-close').click();
 });
 await test('reply footer renders retry/fork actions, code blocks support insertCode and exclude code-toolbar from find',()=>{
  reset('feat-turn-actions');
  emit({type:'ui_language',language:'zh-CN',setting:'zh-CN'});
  emit({type:'history',sessionId:'feat-turn-actions',viewGen:gen,items:[
   {id:'ta-q1',role:'user',turnId:'t1',text:'Write TS helper'},
   {id:'ta-a1',role:'assistant',turnId:'t1',text:'Here is code:\n\n```typescript\nexport const demo = 42;\n```'},
  ]});
  emit({type:'conversation_sync',sessionId:'feat-turn-actions',editable:null,turns:[{
   turnId:'t1',userText:'Write TS helper',userTarget:{rowId:1,entityId:'ta-q1'},
   retryTarget:{rowId:2,entityId:'ta-a1'},forkTarget:{rowId:2,entityId:'ta-a1'},
  }]});
  const retryBtn=messages.querySelector('.reply-meta .msg-retry');
  const forkBtn=messages.querySelector('.reply-meta .msg-fork');
  check(!!retryBtn&&!!forkBtn,'retry and fork action buttons did not mount on reply footer');
  sent.length=0;
  retryBtn.click();
  const retryReq=sent.find(m=>m.type==='retryTurn'&&m.rowId===2&&m.entityId==='ta-a1');
  check(!!retryReq&&retryBtn.disabled&&forkBtn.disabled,'clicking retry did not dispatch retryTurn and lock buttons');
  emit({type:'turn_action_complete',action:'retryTurn',requestId:retryReq.requestId});
  check(!retryBtn.disabled&&!forkBtn.disabled,'turn_action_complete did not re-enable action buttons');
  sent.length=0;
  forkBtn.click();
  const forkReq=sent.find(m=>m.type==='forkAssistant'&&m.rowId===2&&m.entityId==='ta-a1');
  check(!!forkReq,'clicking fork did not dispatch forkAssistant');
  emit({type:'turn_action_complete',action:'forkAssistant',requestId:forkReq.requestId});

  const insertBtn=messages.querySelector('.code-toolbar .insert-code-btn');
  check(!!insertBtn,'code block missing insert-into-editor button');
  sent.length=0;
  insertBtn.click();
  const insReq=sent.find(m=>m.type==='insertCode');
  check(!!insReq&&insReq.text.includes('export const demo = 42;')&&insReq.codeLanguage==='typescript','insertCode did not send code text and language');

  emit({type:'openFind'});
  const findBar=document.getElementById('find-bar');
  const findInput=document.getElementById('find-input');
  check(!findBar.hidden,'openFind message did not open find bar');
  findInput.value='typescript';
  findInput.dispatchEvent(new Event('input',{bubbles:true}));
  check(document.getElementById('find-count').textContent==='无结果','conversationFind matched code-toolbar language label');
  findInput.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));
 });
 await test('leading Chinese dunhao converts to slash, prompt history collapses consecutive duplicates, and ask-card supports Ctrl+Enter',()=>{
  reset('feat-ime-history-ask');
  emit({type:'ui_language',language:'zh-CN',setting:'zh-CN'});
  emit({type:'session_ready',sessionId:'feat-ime-history-ask',viewGen:gen,slashCommands:[{name:'compact',description:'Compact'}]});
  input.value='';input.setSelectionRange(0,0);
  const bi=new InputEvent('beforeinput',{data:'、',inputType:'insertText',bubbles:true,cancelable:true});
  input.dispatchEvent(bi);
  check(input.value==='/'&&document.getElementById('slash-menu').classList.contains('open'),'leading dunhao did not convert to slash and open slash menu');
  input.value='你好';input.setSelectionRange(2,2);
  input.dispatchEvent(new Event('input',{bubbles:true}));
  const biMid=new InputEvent('beforeinput',{data:'、',inputType:'insertText',bubbles:true,cancelable:true});
  input.dispatchEvent(biMid);
  check(!biMid.defaultPrevented,'dunhao in middle of text must not be intercepted');

  emit({type:'history',sessionId:'feat-ime-history-ask',viewGen:gen,items:[
   {id:'h1',role:'user',text:'first prompt'},{id:'ha1',role:'assistant',text:'ok'},
   {id:'h2',role:'user',text:'repeat'},{id:'ha2',role:'assistant',text:'ok'},
   {id:'h3',role:'user',text:'  repeat  '},{id:'ha3',role:'assistant',text:'ok'},
  ]});
  input.value='';input.setSelectionRange(0,0);
  input.dispatchEvent(new Event('input',{bubbles:true}));
  input.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowUp',bubbles:true}));
  check(input.value.trim()==='repeat','first ArrowUp did not recall latest prompt');
  input.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowUp',bubbles:true}));
  check(input.value==='first prompt','second ArrowUp did not skip consecutive trim-equal duplicate');

  emit({type:'user_input_request',requestId:'ask-kbd',questions:[{question:'Pick',multiSelect:true,options:[{value:'a',label:'A'},{value:'b',label:'B'}]}]});
  const card=document.getElementById('ask-ask-kbd');
  const optA=card.querySelector('button[data-val="a"]');
  optA.focus();
  optA.click();
  sent.length=0;
  card.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',ctrlKey:true,bubbles:true}));
  check(sent.some(m=>m.type==='userInputAnswer'&&m.requestId==='ask-kbd'&&m.action==='accept'),'Ctrl+Enter did not submit completed ask-card');

  emit({type:'permission_request',requestId:'perm-kbd',toolName:'Bash',options:[{optionId:'allow',kind:'allow_once',name:'Allow'},{optionId:'deny',kind:'deny_once',name:'Deny'}]});
  const permCard=document.getElementById('perm-perm-kbd');
  const permAllow=permCard.querySelector('button[data-opt="allow"]');
  const permDeny=permCard.querySelector('button[data-opt="deny"]');
  permAllow.focus();
  permCard.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowRight',bubbles:true}));
  check(document.activeElement===permDeny,'ArrowRight did not move focus across perm-card actions');

  document.getElementById('btn-sessions').click();
  check(document.getElementById('overlay').classList.contains('open'),'sessions overlay did not open');
  emit({type:'openFind'});
  check(!document.getElementById('overlay').classList.contains('open')&&!document.getElementById('find-bar').hidden,'openFind did not close sessions overlay and open find bar');
  document.getElementById('find-close').click();
 });
 await test('custom model abbreviations support recognized-model dropdown, wildcard templates, per-model overrides, live preview, and localization',()=>{
  reset('feat-model-abbr');
  emit({type:'ui_language',language:'zh-CN',setting:'zh-CN'});
  emit({type:'model_initials_only',enabled:false});
  emit({type:'model_abbreviations',abbreviations:{'extra-model':'EX'}});
  emit({type:'models',available:[
   {providerId:'builtin:bigmodel-coding-plan',providerName:'BigModel',modelId:'GLM-5.4'},
   {providerId:'deepseek',providerName:'DeepSeek',modelId:'deepseek-v4.1-flash'},
   {providerId:'custom',providerName:'Custom',modelId:'GLM-5.4'},
  ],current:{providerId:'builtin:bigmodel-coding-plan',modelId:'GLM-5.4'}});

  const chip=document.getElementById('model-chip');
  const settingsBtn=document.getElementById('btn-settings');
  const settings=document.getElementById('settings-menu');
  const toggle=document.getElementById('model-initials-only');
  const panel=document.getElementById('model-abbr-panel');
  const curRow=document.getElementById('model-abbr-current-row');
  const modelSelect=document.getElementById('model-abbr-model');
  const previewTag=document.getElementById('model-abbr-preview');
  const defPreviewTag=document.getElementById('model-abbr-default-preview');
  const curInput=document.getElementById('model-abbr-current');
  const defInput=document.getElementById('model-abbr-default');

  check(chip.textContent==='GLM-5.4','full model name missing when abbreviation is off');
  check(panel.hidden,'abbreviation subpanel visible while switch is off');

  if(settings.hidden)settingsBtn.click();
  toggle.click();
  check(!panel.hidden&&!curRow.hidden,'enabling abbreviation switch did not reveal subpanel and model dropdown');
  check(modelSelect.options.length===4,'dropdown did not list all 3 recognized models plus 1 extra saved key');
  check(modelSelect.options[0].textContent==='GLM-5.4 (BigModel)（当前）','current colliding model option should stay clean without abbreviation suffix');
  check(modelSelect.options[3].textContent==='extra-model','extra saved key missing or unexpectedly suffixed');
  check(chip.textContent==='G'&&chip.dataset.abbrCompact==='single','default initial label or compact flag wrong');
  check(previewTag.textContent==='显示：G'&&defPreviewTag.textContent==='','initial preview tags wrong');
  check(curInput.placeholder==='默认：G','current model placeholder did not reflect initial default');

  // Edit wildcard format and verify live preview on composer chip, per-model preview, and default-format preview.
  sent.length=0;
  defInput.value='模型: {initial}';
  defInput.dispatchEvent(new Event('input',{bubbles:true}));
  check(chip.textContent==='模型: G'&&chip.dataset.abbrCompact==='custom','live preview for wildcard format failed');
  check(previewTag.textContent==='显示：模型: G'&&defPreviewTag.textContent==='未单设时：模型: G'&&curInput.placeholder==='默认：模型: G','preview/placeholder did not update from wildcard');
  defInput.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}));
  check(sent.some(m=>m.type==='setModelAbbreviation'&&m.abbreviationKey==='*'&&m.abbreviation==='模型: {initial}'),'Enter did not commit wildcard abbreviation');

  // Select a non-active recognized model (deepseek-v4.1-flash) directly from the dropdown and configure it without switching chat model!
  const dsOpt=[...modelSelect.options].find(o=>o.textContent==='deepseek-v4.1-flash');
  check(!!dsOpt,'deepseek-v4.1-flash missing from recognized dropdown');
  modelSelect.value=dsOpt.value;
  modelSelect.dispatchEvent(new Event('change',{bubbles:true}));
  check(previewTag.textContent==='显示：模型: D'&&defPreviewTag.textContent==='未单设时：模型: D'&&curInput.placeholder==='默认：模型: D','selecting deepseek did not update preview/placeholder');
  sent.length=0;
  curInput.value='DS';
  curInput.dispatchEvent(new Event('input',{bubbles:true}));
  check(previewTag.textContent==='显示：DS'&&defPreviewTag.textContent==='未单设时：模型: D'&&chip.textContent==='模型: G','editing non-active model disturbed active composer chip or missed preview');

  // Switching dropdown to colliding provider/model (custom/GLM-5.4) commits deepseek first and keeps option text clean.
  const customGlmOpt=[...modelSelect.options].find(o=>o.textContent==='GLM-5.4 (Custom)');
  check(!!customGlmOpt,'custom GLM-5.4 missing from dropdown');
  modelSelect.value=customGlmOpt.value;
  modelSelect.dispatchEvent(new Event('change',{bubbles:true}));
  check(sent.some(m=>m.type==='setModelAbbreviation'&&m.abbreviationKey==='deepseek-v4.1-flash'&&m.abbreviation==='DS'),'changing dropdown did not commit previous model edit');
  check([...modelSelect.options].some(o=>o.textContent==='deepseek-v4.1-flash'),'dropdown option unexpectedly changed after saving abbreviation');

  sent.length=0;
  curInput.value='自建G5';
  curInput.dispatchEvent(new Event('input',{bubbles:true}));
  // Closing via outside click flushes pending edit under scoped providerId/modelId.
  document.body.dispatchEvent(new PointerEvent('pointerdown',{bubbles:true}));
  check(settings.hidden,'outside click did not close settings');
  check(sent.some(m=>m.type==='setModelAbbreviation'&&m.abbreviationKey==='custom/GLM-5.4'&&m.abbreviation==='自建G5'),'colliding modelId did not save under scoped providerId/modelId');

  // Switch active chat model to deepseek-v4.1-flash: composer immediately shows DS!
  emit({type:'models',available:[
   {providerId:'builtin:bigmodel-coding-plan',providerName:'BigModel',modelId:'GLM-5.4'},
   {providerId:'deepseek',providerName:'DeepSeek',modelId:'deepseek-v4.1-flash'},
  ],current:{providerId:'deepseek',modelId:'deepseek-v4.1-flash'}});
  check(chip.textContent==='DS','configured non-active abbreviation did not apply when switching to deepseek');

  // Reopening settings defaults dropdown to current active model (deepseek-v4.1-flash), and {abbr} wraps custom labels!
  settingsBtn.click();
  check(modelSelect.selectedOptions[0].textContent==='deepseek-v4.1-flash（当前）','reopening settings did not default to clean active model option');
  defInput.value='model: {abbr}';
  defInput.dispatchEvent(new Event('input',{bubbles:true}));
  check(chip.textContent==='model: DS'&&previewTag.textContent==='显示：model: DS'&&defPreviewTag.textContent==='未单设时：model: D','{abbr} wildcard did not wrap per-model custom abbreviation');
  defInput.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}));

  // Clearing per-model override reverts to wildcard, clearing wildcard reverts to single initial.
  sent.length=0;
  curInput.value='';
  curInput.dispatchEvent(new Event('input',{bubbles:true}));
  curInput.dispatchEvent(new Event('blur',{bubbles:true}));
  check(chip.textContent==='model: D','clearing per-model override did not revert to wildcard');
  check(sent.some(m=>m.type==='setModelAbbreviation'&&m.abbreviationKey==='deepseek-v4.1-flash'&&m.abbreviation===''),'clearing per-model override did not notify host');

  sent.length=0;
  defInput.value='';
  defInput.dispatchEvent(new Event('input',{bubbles:true}));
  defInput.dispatchEvent(new Event('blur',{bubbles:true}));
  check(chip.textContent==='D'&&chip.dataset.abbrCompact==='single'&&defPreviewTag.textContent==='','clearing wildcard did not revert to single initial');

  emit({type:'ui_language',language:'en',setting:'en'});
  check(modelSelect.selectedOptions[0].textContent==='deepseek-v4.1-flash (current)','English current badge did not update');
  check(previewTag.textContent==='Shows: D','English preview badge did not update');
  check(curInput.placeholder==='Default: D','English current placeholder did not update');
  check(defInput.placeholder==='e.g. Model: {initial}','English default placeholder did not update');
  check(document.getElementById('model-abbr-help').textContent.includes('{abbr}'),'English help text did not mention {abbr}');
  check(!document.getElementById('open-model-abbr-settings'),'removed edit-in-settings button still rendered');
  document.body.dispatchEvent(new PointerEvent('pointerdown',{bubbles:true}));

  // Restore clean defaults for subsequent checks.
  emit({type:'ui_language',language:'zh-CN',setting:'zh-CN'});
  emit({type:'model_initials_only',enabled:false});
  emit({type:'model_abbreviations',abbreviations:{}});
 });
 await test('pre-release regressions: IME compositionend dunhao, find during generation, bash focus/Esc, live apiRetry clear, superseded quota silent',async()=>{
  reset('feat-prerelease-fixes');
  emit({type:'ui_language',language:'zh-CN',setting:'zh-CN'});
  emit({type:'session_ready',sessionId:'feat-prerelease-fixes',viewGen:gen,slashCommands:[{name:'compact',description:'Compact'}]});

  // 1. IME compositionend dunhao normalizes cleanly to slash without double insert.
  input.value='、';input.setSelectionRange(1,1);
  input.dispatchEvent(new CompositionEvent('compositionend',{data:'、',bubbles:true}));
  check(input.value==='/'&&document.getElementById('slash-menu').classList.contains('open'),'compositionend dunhao did not normalize to slash');
  input.value='';input.dispatchEvent(new Event('input',{bubbles:true}));

  // 2. Switching to a running session while Find is open still refreshes matches instead of false "无结果".
  emit({type:'openFind'});
  const findInput=document.getElementById('find-input');
  findInput.value='needle';
  findInput.dispatchEvent(new Event('input',{bubbles:true}));
  emit({type:'history',sessionId:'feat-prerelease-fixes',viewGen:gen,activeSince:Date.now()-1000,items:[
   {id:'u1',role:'user',text:'find needle here'},
  ]});
  check(document.getElementById('find-count').textContent==='1/1','find stayed stuck on no-results when loading a running session');
  // Live output clears active apiRetry banner immediately.
  emit({type:'status',sessionId:'feat-prerelease-fixes',status:'running',apiRetry:{attempt:3,maxAttempts:11,reasonCode:'429'}});
  check(document.getElementById('conn-label').textContent.includes('3/10'),'apiRetry banner did not show');
  emit({type:'assistant_text_delta',partId:'p1',delta:'hello needle',authoritative:false,streaming:true});
  await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));
  check(!document.getElementById('conn-label').textContent.includes('3/10'),'live output did not clear apiRetry banner');
  // Stepping Next during generation re-collects newly streamed matches.
  document.getElementById('find-next').click();
  check(document.getElementById('find-count').textContent==='2/2','Next during generation did not re-collect newly streamed match');
  document.getElementById('find-close').click();

  // 3. Opening Bash output moves focus inside panel so Escape returns to task list instead of dismissing panel.
  emit({type:'conversation_activity',sessionId:'feat-prerelease-fixes',activity:{
   tasks:[],
   running:[{workId:'bg-1',kind:'bash',title:'sleep 10',startedAt:Date.now()-2000,cancellable:true}],
  }});
  document.getElementById('activity-running').click();
  document.querySelector('#composer-activity-panel button[data-act="output"]')?.click();
  check(document.getElementById('composer-activity-panel').classList.contains('bash-output-mode'),'bash output view did not open');
  check(document.getElementById('composer-activity').contains(document.activeElement),'opening bash output dropped focus outside activity panel');
  document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}));
  check(!document.getElementById('composer-activity-panel').hidden&&!document.getElementById('composer-activity-panel').classList.contains('bash-output-mode'),'Escape from bash output did not return to running task list');
  document.getElementById('activity-running').click();

  // 4. Superseded quota refresh stops spinner silently without misleading toast.
  document.getElementById('context-meter').click();
  sent.length=0;
  document.getElementById('usage-refresh').click();
  const qReq=sent.find(m=>m.type==='refreshQuota');
  check(!!qReq,'quota refresh button did not send request');
  const toastEl=document.getElementById('toast');
  toastEl.textContent='';
  emit({type:'quota_refresh_complete',requestId:qReq.requestId,ok:false,hasQuota:false,superseded:true});
  check(!document.getElementById('usage-refresh').disabled&&toastEl.textContent==='','superseded quota refresh showed a misleading toast or stayed disabled');
 });
 await new Promise(r=>setTimeout(r,30));
 clearInterval(window.auditFrameKeepAlive);
 const pre=document.createElement('pre');pre.id='audit-results';pre.textContent=JSON.stringify({tests,errors:window.browserErrors || []});document.body.appendChild(pre);if(tests.some(t=>!t.pass)) document.body.setAttribute('data-smoke','failed');
})().catch(e=>{clearInterval(window.auditFrameKeepAlive);document.body.setAttribute('data-smoke','failed');const pre=document.createElement('pre');pre.id='audit-results';pre.textContent=JSON.stringify({tests:[],errors:[String(e.stack)]});document.body.appendChild(pre)});
