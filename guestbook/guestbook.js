// Shows the guestbook posts and sends new ones.
// The posts live in a small service at /guestbook/api (see _guestbook-worker/).
// Post text is always shown as plain text, never as HTML.

(function () {
  'use strict';

  var API = '/guestbook/api';
  var KEY_NAME = 'guestbook-owner-key';
  var PAGE_SIZE = 30;

  var list = document.getElementById('gb-posts');
  var status = document.getElementById('gb-status');
  var moreButton = document.getElementById('gb-more');
  var form = document.getElementById('gb-form');
  var nameInput = document.getElementById('gb-name');
  var messageInput = document.getElementById('gb-message');
  var submitButton = document.getElementById('gb-submit');
  var formStatus = document.getElementById('gb-form-status');
  var ownerToggle = document.getElementById('gb-owner-toggle');
  var ownerForm = document.getElementById('gb-owner-form');
  var ownerKeyInput = document.getElementById('gb-owner-key');
  var ownerStatus = document.getElementById('gb-owner-status');

  var nextBefore = null;
  var ownerKey = null;
  try {
    ownerKey = window.localStorage.getItem(KEY_NAME);
  } catch (e) {}

  // ----- Talking to the service -----

  function call(path, options) {
    options = options || {};
    var headers = {};
    if (options.body) headers['Content-Type'] = 'application/json';
    if (options.owner && ownerKey) headers['Authorization'] = 'Bearer ' + ownerKey;
    return fetch(API + path, {
      method: options.method || 'GET',
      headers: headers,
      body: options.body ? JSON.stringify(options.body) : undefined,
    }).then(function (res) {
      return res.json().then(function (data) {
        return { status: res.status, data: data };
      });
    });
  }

  var OFFLINE = 'Could not reach the guestbook. Try again in a bit.';

  // ----- Showing posts -----

  function el(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function when(iso) {
    var date = new Date(iso);
    if (isNaN(date)) return iso;
    return date.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
  }

  function renderPost(post) {
    var card = el('div', 'gb-post');
    card.id = 'post-' + post.id;

    var meta = el('p', 'gb-meta');
    meta.appendChild(el('span', 'gb-name', post.name));
    meta.appendChild(
      el('span', 'gb-when', ' · ' + when(post.created_at) + (post.edited_at ? ' · edited by Simon' : '')),
    );
    card.appendChild(meta);
    card.appendChild(el('p', 'gb-message', post.message));

    if (ownerKey) card.appendChild(ownerTools(card, post));
    return card;
  }

  function setStatus(text) {
    if (!status.parentNode) list.appendChild(status);
    status.textContent = text;
    status.hidden = !text;
  }

  function loadPosts(reset) {
    var path = '/posts?limit=' + PAGE_SIZE + (!reset && nextBefore ? '&before=' + nextBefore : '');
    if (reset) setStatus('Loading posts…');
    moreButton.disabled = true;
    return call(path)
      .then(function (res) {
        if (!res.data.ok) throw new Error(res.data.error);
        if (reset) {
          list.textContent = '';
          list.appendChild(status);
        }
        res.data.posts.forEach(function (post) {
          list.appendChild(renderPost(post));
        });
        nextBefore = res.data.next_before;
        moreButton.hidden = !nextBefore;
        setStatus(list.querySelector('.gb-post') ? '' : 'No posts yet. Be the first.');
      })
      .catch(function () {
        setStatus('The posts could not be loaded right now. Try again in a bit.');
      })
      .then(function () {
        moreButton.disabled = false;
      });
  }

  moreButton.addEventListener('click', function () {
    loadPosts(false);
  });

  // ----- Writing a post -----

  form.addEventListener('submit', function (event) {
    event.preventDefault();
    var message = messageInput.value.trim();
    if (!message) {
      formStatus.textContent = 'Write something first.';
      return;
    }
    submitButton.disabled = true;
    formStatus.textContent = 'Posting…';
    call('/posts', { method: 'POST', body: { name: nameInput.value, message: message } })
      .then(function (res) {
        if (!res.data.ok) {
          formStatus.textContent = res.data.error || 'That did not work. Try again.';
          return;
        }
        var post = res.data.post;
        var existing = document.getElementById('post-' + post.id);
        if (!existing) {
          list.insertBefore(renderPost(post), list.querySelector('.gb-post'));
          setStatus('');
        }
        messageInput.value = '';
        formStatus.textContent = res.data.duplicate ? 'That post is already up.' : 'Posted. Thank you!';
      })
      .catch(function () {
        formStatus.textContent = OFFLINE;
      })
      .then(function () {
        submitButton.disabled = false;
      });
  });

  // ----- Owner: edit and delete -----

  function smallButton(label) {
    var button = el('button', 'gb-button gb-small', label);
    button.type = 'button';
    return button;
  }

  function ownerTools(card, post) {
    var tools = el('div', 'gb-tools');
    var editButton = smallButton('Edit');
    var deleteButton = smallButton('Delete');
    var note = el('span', 'gb-tools-note');
    note.setAttribute('role', 'status');
    tools.appendChild(editButton);
    tools.appendChild(deleteButton);
    tools.appendChild(note);

    var armed = null;
    deleteButton.addEventListener('click', function () {
      if (!armed) {
        deleteButton.textContent = 'Really delete?';
        armed = setTimeout(function () {
          armed = null;
          deleteButton.textContent = 'Delete';
        }, 4000);
        return;
      }
      clearTimeout(armed);
      deleteButton.disabled = true;
      call('/posts/' + post.id, { method: 'DELETE', owner: true })
        .then(function (res) {
          if (res.data.ok || res.status === 404) {
            card.remove();
            if (!list.querySelector('.gb-post')) setStatus('No posts yet. Be the first.');
          } else {
            note.textContent = res.data.error;
            deleteButton.disabled = false;
            deleteButton.textContent = 'Delete';
            armed = null;
          }
        })
        .catch(function () {
          note.textContent = OFFLINE;
          deleteButton.disabled = false;
        });
    });

    editButton.addEventListener('click', function () {
      var messageNode = card.querySelector('.gb-message');
      var box = el('textarea', 'gb-edit-box');
      box.value = post.message;
      box.rows = 5;
      box.maxLength = 2000;
      var save = smallButton('Save');
      var cancel = smallButton('Cancel');
      var editor = el('div', 'gb-editor');
      editor.appendChild(box);
      editor.appendChild(save);
      editor.appendChild(cancel);
      messageNode.hidden = true;
      tools.hidden = true;
      card.insertBefore(editor, tools);
      box.focus();

      function close() {
        editor.remove();
        messageNode.hidden = false;
        tools.hidden = false;
      }
      cancel.addEventListener('click', close);
      save.addEventListener('click', function () {
        save.disabled = true;
        call('/posts/' + post.id, { method: 'PATCH', owner: true, body: { message: box.value } })
          .then(function (res) {
            if (res.data.ok) {
              card.replaceWith(renderPost(res.data.post));
            } else {
              close();
              note.textContent = res.data.error;
            }
          })
          .catch(function () {
            close();
            note.textContent = OFFLINE;
          });
      });
    });

    return tools;
  }

  function showOwnerState() {
    ownerToggle.textContent = ownerKey ? 'Lock owner tools' : 'Owner';
    ownerForm.hidden = true;
  }

  ownerToggle.addEventListener('click', function (event) {
    event.preventDefault();
    if (ownerKey) {
      ownerKey = null;
      try {
        window.localStorage.removeItem(KEY_NAME);
      } catch (e) {}
      showOwnerState();
      loadPosts(true);
      return;
    }
    ownerForm.hidden = !ownerForm.hidden;
    ownerStatus.textContent = '';
    if (!ownerForm.hidden) ownerKeyInput.focus();
  });

  ownerForm.addEventListener('submit', function (event) {
    event.preventDefault();
    var tried = ownerKeyInput.value;
    if (!tried) return;
    ownerKey = tried;
    ownerStatus.textContent = 'Checking…';
    call('/owner', { owner: true })
      .then(function (res) {
        if (!res.data.ok) {
          ownerKey = null;
          ownerStatus.textContent = res.data.error || 'That owner key is not right.';
          return;
        }
        try {
          window.localStorage.setItem(KEY_NAME, tried);
        } catch (e) {}
        ownerKeyInput.value = '';
        ownerStatus.textContent = '';
        showOwnerState();
        loadPosts(true);
      })
      .catch(function () {
        ownerKey = null;
        ownerStatus.textContent = OFFLINE;
      });
  });

  showOwnerState();
  loadPosts(true);
})();
