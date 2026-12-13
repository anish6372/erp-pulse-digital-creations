import { api } from '../lib/api.js';
import { state } from '../lib/state.js';
import { $, esc, initials, toast } from '../lib/dom.js';
import { icon } from '../lib/icons.js';
import { getSocket } from '../lib/socket.js';
import { updateNotifications } from './notifications.js';
import { openGroupModal } from '../components/modals.js';

let groups = [];
let directUnread = {};
let typingUsers = new Map(); // key: userId or 'group:<id>:<userId>' -> name
let typingTimers = new Map();
let socketWired = false;
let composeTypingActive = false;
let composeTypingTimer = null;

// The message box is rebuilt whenever a conversation is redrawn. Keep whatever was being typed if it
// is still the same conversation, and put the cursor back so nobody has to click into it again.
const draftFor = (key) => ($('chatInput')?.dataset.chat === key ? $('chatInput').value : '');

function readyToType(key, draft) {
  const input = $('chatInput');
  input.dataset.chat = key;
  input.value = draft;
  $('messages').scrollTop = $('messages').scrollHeight;
  // On a phone, opening a chat should not pop the keyboard over it; after sending it stays open.
  if (justSent === key || !window.matchMedia('(pointer: coarse)').matches) input.focus({ preventScroll: true });
  justSent = '';
  $('chatForm').scrollIntoView({ block: 'nearest' });
}
let justSent = '';

// Typing anywhere on the Chat page goes into the open conversation.
document.addEventListener('keydown', (e) => {
  const input = $('chatInput');
  if (state.currentPage !== 'chat' || !input || e.key.length !== 1 || e.key === ' ' || e.ctrlKey || e.metaKey || e.altKey) return;
  if (e.target.closest?.('input,textarea,select,[contenteditable]') || document.querySelector('.modal.show,.cmd:not(.hidden)')) return;
  input.focus({ preventScroll: true });
});

function timeAgo(iso) {
  if (!iso) return 'never';
  const diffMs = Date.now() - new Date(iso).getTime();
  const mins = Math.round(diffMs / 60000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.round(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  const days = Math.round(hrs / 24);
  return `${days}d ago`;
}

function presenceLine(userId) {
  const online = state.onlineUsers.has(userId);
  const lastSeen = state.lastSeen[userId];
  return { online, text: online ? 'Online' : lastSeen ? `Last seen ${timeAgo(lastSeen)}` : 'Offline' };
}

export async function renderChat() {
  wireSocketListeners();
  await refreshGroupList(false);
  await refreshDirectUnread(false);
  // Fresh entry into Chat always shows the list first - whoever has an unread message
  // sorted to the top with their count - rather than silently reopening whatever
  // conversation was last viewed, which would clear that badge before it's even seen.
  // Switching between the Direct/Groups tabs below still restores the open conversation,
  // since that's mid-session navigation, not a fresh arrival at the page.
  state.selectedChatId = null;
  state.selectedGroupId = null;
  renderShell();
}

export async function refreshDirectUnread(rerender = true) {
  try {
    const d = await api('/api/chat/unread');
    directUnread = d.counts || {};
  } catch (e) {
    directUnread = {};
  }
  if (rerender && $('chatListItems')) renderListItems();
}

function renderShell() {
  const { me } = state;
  $('page-chat').innerHTML = `<div class="title"><h1>Company Chat</h1><p>Direct messages and group conversations, live.</p></div>
  <div class="card chat">
    <div class="chatList">
      <div class="chat-tabs">
        <button class="chat-tab ${state.chatMode === 'direct' ? 'active' : ''}" id="tabDirect">Direct</button>
        <button class="chat-tab ${state.chatMode === 'group' ? 'active' : ''}" id="tabGroups">Groups</button>
        <button class="btn alt chat-newgroup" id="newGroupBtn" title="New group">${icon('plus')}</button>
      </div>
      <div id="chatListItems"></div>
    </div>
    <div class="chatBody" id="chatBody"><div class="empty">Select a conversation to start.</div></div>
  </div>`;
  $('tabDirect').onclick = () => {
    state.chatMode = 'direct';
    renderShell();
  };
  $('tabGroups').onclick = async () => {
    state.chatMode = 'group';
    await refreshGroupList(false);
    renderShell();
  };
  $('newGroupBtn').onclick = openGroupModal;
  renderListItems();
  if (state.chatMode === 'direct' && state.selectedChatId) openChat(state.selectedChatId);
  else if (state.chatMode === 'group' && state.selectedGroupId) openGroupChat(state.selectedGroupId);
}

function renderListItems() {
  const el = $('chatListItems');
  if (!el) return;
  if (state.chatMode === 'direct') {
    // Like WhatsApp: whoever has an unread message jumps to the top of the list, so an
    // unreplied message is never buried below everyone else just by alphabetical order.
    const users = state.boot.users
      .filter((x) => x.active && x.id !== state.me.id)
      .sort((a, b) => (directUnread[b.id] || 0) - (directUnread[a.id] || 0));
    el.innerHTML = users
      .map((u) => {
        const p = presenceLine(u.id);
        const unread = directUnread[u.id] || 0;
        return `<div class="chatUser ${state.selectedChatId === u.id ? 'sel' : ''}" data-user-id="${u.id}">
          <div class="row"><div class="avatar-wrap"><div class="avatar">${initials(u.name)}</div><span class="presence-dot ${p.online ? 'online' : ''}"></span>${
            unread ? `<span class="badge red unread-dot">${unread}</span>` : ''
          }</div>
          <div><b>${esc(u.name)}</b><div class="mini">${esc(p.text)}</div></div></div>
        </div>`;
      })
      .join('');
    el.querySelectorAll('[data-user-id]').forEach((e) => (e.onclick = () => openChat(Number(e.dataset.userId))));
  } else {
    el.innerHTML = groups.length
      ? groups
          .map(
            (g) => `<div class="chatUser ${state.selectedGroupId === g.id ? 'sel' : ''}" data-group-id="${g.id}">
        <div class="row"><div class="avatar group-avatar">${icon('groupchat')}</div>
        <div><b>${esc(g.name)}</b><div class="mini">${g.members.length} members${g.last_message ? ' &bull; ' + esc(g.last_message.slice(0, 28)) : ''}</div></div></div>
        ${g.unread ? `<span class="badge red group-unread">${g.unread}</span>` : ''}
      </div>`
          )
          .join('')
      : '<div class="empty">No groups yet. Create one above.</div>';
    el.querySelectorAll('[data-group-id]').forEach((e) => (e.onclick = () => openGroupChat(Number(e.dataset.groupId))));
  }
}

export async function refreshGroupList(rerender = true) {
  try {
    const d = await api('/api/chat/groups');
    groups = d.groups || [];
  } catch (e) {
    groups = [];
  }
  if (rerender && $('chatListItems')) renderListItems();
}

// WhatsApp-style status, shown only on bubbles the current user sent. The "seen" class
// (not just the text) is what lets the CSS give it a different color, like WhatsApp's
// blue double-tick - a plain text change alone can't be styled differently from "Sent".
function bubbleStatus(m) {
  if (m.sender_id !== state.me.id) return '';
  return ` &bull; <span class="bubble-status ${m.read_at ? 'seen' : ''}">${m.read_at ? 'Seen' : 'Sent'}</span>`;
}

export async function openChat(id) {
  state.chatMode = 'direct';
  state.selectedChatId = id;
  const d = await api('/api/chat?with_id=' + id);
  if (state.chatMode !== 'direct' || state.selectedChatId !== id) return; // another chat was opened meanwhile
  const draft = draftFor('user:' + id);
  const other = d.user;
  const p = presenceLine(id);
  const body = d.messages
    .map(
      (m) =>
        `<div class="bubble ${m.sender_id === state.me.id ? 'mine' : ''}" data-msg-id="${m.id}">${esc(m.body)}<small>${new Date(m.created_at).toLocaleString(
          'en-IN'
        )}${bubbleStatus(m)}</small></div>`
    )
    .join('');
  $('chatBody').innerHTML = `<div class="sectionHead"><h3>${esc(other.name)} <span class="presence-pill ${p.online ? 'online' : ''}">${esc(p.text)}</span></h3></div>
    <div class="messages" id="messages">${body || '<div class="empty">No messages yet.</div>'}</div>
    <div class="typing-line" id="typingLine"></div>
    <form id="chatForm" class="row" style="margin-top:8px"><input id="chatInput" placeholder="Type a message..." style="flex:1;padding:10px;border:1px solid var(--line);border-radius:10px" required autocomplete="off"><button class="btn">${icon(
      'send'
    )}<span>Send</span></button></form>`;
  readyToType('user:' + id, draft);
  $('chatForm').addEventListener('submit', sendDirectMessage);
  wireComposeTyping($('chatInput'), { toUserId: id });
  document.querySelectorAll('.chatUser[data-user-id]').forEach((e) => e.classList.toggle('sel', Number(e.dataset.userId) === id));
  if (directUnread[id]) {
    delete directUnread[id];
    renderListItems();
  }
}

// Sends a message. If it fails, the text goes back into the box instead of being lost.
async function post(url, payload, key) {
  try {
    await api(url, { method: 'POST', body: JSON.stringify(payload) });
    justSent = key;
    return true;
  } catch (e) {
    const input = $('chatInput');
    if (input?.dataset.chat === key) input.value = [payload.body, input.value].filter(Boolean).join(' ');
    toast(e.message || 'Message not sent');
    return false;
  }
}

async function sendDirectMessage(e) {
  e.preventDefault();
  const body = $('chatInput').value.trim();
  if (!body) return;
  $('chatInput').value = '';
  const id = state.selectedChatId;
  stopComposeTyping({ toUserId: id });
  if (!(await post('/api/chat', { receiver_id: id, body }, 'user:' + id))) return;
  if (state.chatMode === 'direct' && state.selectedChatId === id) await openChat(id);
  await updateNotifications();
}

export async function openGroupChat(id) {
  state.chatMode = 'group';
  state.selectedGroupId = id;
  const socket = getSocket();
  if (socket) socket.emit('group:join', id);
  const d = await api('/api/chat/groups/' + id + '/messages');
  if (state.chatMode !== 'group' || state.selectedGroupId !== id) return; // another chat was opened meanwhile
  const draft = draftFor('group:' + id);
  const body = d.messages
    .map(
      (m) =>
        `<div class="bubble ${m.sender_id === state.me.id ? 'mine' : ''}">${m.sender_id !== state.me.id ? `<div class="bubble-sender">${esc(m.sender_name)}</div>` : ''}${esc(
          m.body
        )}<small>${new Date(m.created_at).toLocaleString('en-IN')}</small></div>`
    )
    .join('');
  $('chatBody').innerHTML = `<div class="sectionHead"><h3>${esc(d.group.name)} <span class="mini">${d.members.length} members</span></h3></div>
    <div class="messages" id="messages">${body || '<div class="empty">No messages yet.</div>'}</div>
    <div class="typing-line" id="typingLine"></div>
    <form id="chatForm" class="row" style="margin-top:8px"><input id="chatInput" placeholder="Message the group..." style="flex:1;padding:10px;border:1px solid var(--line);border-radius:10px" required autocomplete="off"><button class="btn">${icon(
      'send'
    )}<span>Send</span></button></form>`;
  readyToType('group:' + id, draft);
  $('chatForm').addEventListener('submit', (e) => sendGroupMessage(e, id));
  wireComposeTyping($('chatInput'), { groupId: id });
  document.querySelectorAll('.chatUser[data-group-id]').forEach((e) => e.classList.toggle('sel', Number(e.dataset.groupId) === id));
  await refreshGroupList();
}

async function sendGroupMessage(e, groupId) {
  e.preventDefault();
  const body = $('chatInput').value.trim();
  if (!body) return;
  $('chatInput').value = '';
  stopComposeTyping({ groupId });
  if (!(await post('/api/chat/groups/' + groupId + '/messages', { body }, 'group:' + groupId))) return;
  if (state.chatMode === 'group' && state.selectedGroupId === groupId) await openGroupChat(groupId);
}

function wireComposeTyping(inputEl, target) {
  if (!inputEl) return;
  inputEl.addEventListener('input', () => {
    const socket = getSocket();
    if (!socket) return;
    if (!composeTypingActive) {
      composeTypingActive = true;
      socket.emit('typing:start', target);
    }
    clearTimeout(composeTypingTimer);
    composeTypingTimer = setTimeout(() => stopComposeTyping(target), 1500);
  });
}

function stopComposeTyping(target) {
  const socket = getSocket();
  clearTimeout(composeTypingTimer);
  if (composeTypingActive && socket) socket.emit('typing:stop', target);
  composeTypingActive = false;
}

function appendBubble(container, className, innerHtml) {
  const emptyState = container.querySelector('.empty');
  if (emptyState) emptyState.remove();
  const bubble = document.createElement('div');
  bubble.className = className;
  bubble.innerHTML = innerHtml;
  container.appendChild(bubble);
  container.scrollTop = container.scrollHeight;
}

function setTypingIndicator(text) {
  const el = $('typingLine');
  if (el) el.textContent = text;
}

function recomputeTypingLine() {
  const names = Array.from(typingUsers.values());
  if (!names.length) return setTypingIndicator('');
  setTypingIndicator(`${names.join(', ')} ${names.length === 1 ? 'is' : 'are'} typing…`);
}

function wireSocketListeners() {
  if (socketWired) return;
  const socket = getSocket();
  if (!socket) return;
  socketWired = true;

  socket.on('message:new', async (m) => {
    const involvesOpenChat =
      state.chatMode === 'direct' &&
      ((m.sender_id === state.selectedChatId && m.receiver_id === state.me.id) || (m.receiver_id === state.selectedChatId && m.sender_id === state.me.id));
    if (involvesOpenChat && $('messages')) {
      const bubble = document.createElement('div');
      bubble.className = 'bubble' + (m.sender_id === state.me.id ? ' mine' : '');
      bubble.dataset.msgId = m.id;
      bubble.innerHTML = `${esc(m.body)}<small>${new Date(m.created_at).toLocaleString('en-IN')}${bubbleStatus(m)}</small>`;
      const emptyState = $('messages').querySelector('.empty');
      if (emptyState) emptyState.remove();
      $('messages').appendChild(bubble);
      $('messages').scrollTop = $('messages').scrollHeight;
      if (m.sender_id !== state.me.id) api('/api/chat?with_id=' + m.sender_id).catch(() => {});
    } else if (m.receiver_id === state.me.id) {
      await refreshDirectUnread(state.currentPage === 'chat');
    }
    await updateNotifications();
  });

  // The other person just read our messages - flip "Sent" to "Seen" on whatever's
  // currently shown, without refetching anything.
  socket.on('messages:read', ({ by }) => {
    if (state.chatMode !== 'direct' || state.selectedChatId !== by || !$('messages')) return;
    $('messages')
      .querySelectorAll('.bubble.mine .bubble-status')
      .forEach((el) => {
        el.textContent = 'Seen';
        el.classList.add('seen');
      });
  });

  socket.on('group:message:new', async (m) => {
    const involvesOpenGroup = state.chatMode === 'group' && m.group_id === state.selectedGroupId;
    if (involvesOpenGroup && $('messages')) {
      appendBubble(
        $('messages'),
        'bubble' + (m.sender_id === state.me.id ? ' mine' : ''),
        `${m.sender_id !== state.me.id ? `<div class="bubble-sender">${esc(m.sender_name)}</div>` : ''}${esc(m.body)}<small>${new Date(m.created_at).toLocaleString('en-IN')}</small>`
      );
      api('/api/chat/groups/' + m.group_id + '/messages').catch(() => {});
    } else if (state.currentPage === 'chat') {
      await refreshGroupList(state.chatMode === 'group');
    }
    await updateNotifications();
  });

  socket.on('group:created', () => {
    if (state.currentPage === 'chat') refreshGroupList(state.chatMode === 'group');
  });

  socket.on('typing', ({ fromUserId, fromName, groupId }) => {
    const key = groupId ? `group:${groupId}:${fromUserId}` : `user:${fromUserId}`;
    const relevant = groupId ? state.chatMode === 'group' && state.selectedGroupId === groupId : state.chatMode === 'direct' && state.selectedChatId === fromUserId;
    if (!relevant) return;
    typingUsers.set(key, fromName);
    clearTimeout(typingTimers.get(key));
    typingTimers.set(
      key,
      setTimeout(() => {
        typingUsers.delete(key);
        recomputeTypingLine();
      }, 3000)
    );
    recomputeTypingLine();
  });

  socket.on('typing:stop', ({ fromUserId, groupId }) => {
    const key = groupId ? `group:${groupId}:${fromUserId}` : `user:${fromUserId}`;
    typingUsers.delete(key);
    clearTimeout(typingTimers.get(key));
    recomputeTypingLine();
  });

  document.addEventListener('presence:changed', () => {
    if (state.currentPage === 'chat') {
      renderListItems();
      if (state.chatMode === 'direct' && state.selectedChatId) {
        const p = presenceLine(state.selectedChatId);
        const pill = document.querySelector('.presence-pill');
        if (pill) {
          pill.textContent = p.text;
          pill.classList.toggle('online', p.online);
        }
      }
    }
  });
}
