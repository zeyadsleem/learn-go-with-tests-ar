/*!
 * arabic-quiz — self-contained quiz component for Arabic course sites.
 * No framework, no backend, no sign-in. Questions load from JSON next to the page;
 * progress is kept in localStorage on the reader's device.
 *
 * Drop-in:
 *   <link rel="stylesheet" href="quiz/arabic-quiz.css">
 *   <script src="quiz/arabic-quiz.js" defer></script>
 *
 * Mounts quizzes two ways:
 *   1. Inline: <div data-quiz="quizzes/foo.json"></div>
 *   2. Manifest: quiz/manifest.json maps page paths to quiz files; matching pages get
 *      a quiz appended after the article. Override the host with manifest.host.
 *
 * License: MIT.
 */
(function () {
  'use strict';

  var SCRIPT = document.currentScript;
  var BASE = (function () {
    try {
      return new URL('.', SCRIPT.src).href;
    } catch (e) {
      return null;
    }
  })();

  var CFG = window.ArabicQuizConfig || {};
  var STORE_PREFIX = CFG.storagePrefix || 'arabic-quiz:';
  var TEXT_TYPES = { 'fill-blank': 1, 'short-answer': 1, 'predict-output': 1 };
  var KEYS = ['أ', 'ب', 'ج', 'د', 'هـ', 'و', 'ز', 'ح'];
  var MULTI_TYPES = { 'multiple-select': 1 };

  /* ---------- small helpers ---------- */

  function make(tag, cls, attrs) {
    var node = document.createElement(tag);
    if (cls) node.className = cls;
    if (attrs) {
      Object.keys(attrs).forEach(function (k) {
        if (k === 'text') node.textContent = attrs[k];
        else if (k === 'html') node.innerHTML = attrs[k];
        else node.setAttribute(k, attrs[k]);
      });
    }
    return node;
  }

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  // Escape, then allow a small, safe subset: fenced code, `inline code`, **bold**, *italic*.
  function rich(text) {
    var src = String(text == null ? '' : text);
    var blocks = [];
    src = src.replace(/```([a-zA-Z0-9+#-]*)\n([\s\S]*?)```/g, function (_m, lang, code) {
      blocks.push('<pre class="aq-code" dir="ltr" data-lang="' + esc(lang) + '"><code>' + esc(code.replace(/\n$/, '')) + '</code></pre>');
      return '\u0000B' + (blocks.length - 1) + '\u0000';
    });
    var out = esc(src)
      .replace(/`([^`]+)`/g, '<code dir="ltr">$1</code>')
      .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
      .replace(/(^|[\s(])\*([^*\n]+)\*/g, '$1<em>$2</em>')
      .replace(/\n{2,}/g, '</p><p>')
      .replace(/\n/g, '<br>');
    out = '<p>' + out + '</p>';
    return out.replace(/\u0000B(\d+)\u0000/g, function (_m, i) {
      return blocks[Number(i)];
    });
  }

  function norm(s) {
    return String(s == null ? '' : s)
      .replace(/[\u064B-\u0652\u0670\u0640]/g, '') // harakat + tatweel
      .replace(/[أإآٱ]/g, 'ا')
      .replace(/ى/g, 'ي')
      .replace(/ة/g, 'ه')
      .replace(/[٠-٩]/g, function (d) { return String(d.charCodeAt(0) - 1632); })
      .replace(/[۰-۹]/g, function (d) { return String(d.charCodeAt(0) - 1776); })
      .replace(/[\u200c\u200d\u200e\u200f]/g, '')
      .replace(/[`"'«»’‘]/g, '')
      .replace(/[.;:!?،؛]+$/g, '')
      .replace(/\s+/g, ' ')
      .trim()
      .toLowerCase();
  }

  function asArray(v) {
    if (v == null) return [];
    return Array.isArray(v) ? v.map(String) : [String(v)];
  }

  function store(key, value) {
    try {
      if (value === undefined) {
        var raw = window.localStorage.getItem(STORE_PREFIX + key);
        return raw ? JSON.parse(raw) : null;
      }
      window.localStorage.setItem(STORE_PREFIX + key, JSON.stringify(value));
    } catch (e) {
      /* private mode, quota, disabled storage: progress just does not persist */
    }
    return null;
  }

  /* ---------- grading ---------- */

  function isChoice(q) {
    return !TEXT_TYPES[q.type];
  }

  function gradeChoice(q, picked) {
    var want = asArray(q.answer).map(String).sort();
    var got = picked.map(String).sort();
    return want.length === got.length && want.every(function (v, i) { return v === got[i]; });
  }

  function gradeText(q, typed) {
    var got = norm(typed);
    if (!got) return false;
    return asArray(q.answer).some(function (a) { return norm(a) === got; });
  }

  /* ---------- quiz view ---------- */

  function Quiz(quiz, mount) {
    this.quiz = quiz;
    this.mount = mount;
    this.questions = quiz.questions || [];
    this.key = quiz.id || (location.pathname + '#' + (mount.dataset.quiz || ''));
    this.saved = store(this.key) || { answers: {} };
    if (!this.saved.answers) this.saved.answers = {};
    this.index = 0;
    this.state = null;
    this.render();
    this.show(0);
  }

  Quiz.prototype.persist = function () {
    this.saved.updatedAt = new Date().toISOString();
    store(this.key, this.saved);
  };

  Quiz.prototype.render = function () {
    this.mount.setAttribute('data-aq-mounted', '1');
    var root = make('section', 'aq', { dir: 'rtl', lang: 'ar', 'data-aq-id': this.key });
    var head = make('header', 'aq-head');
    var title = make('p', 'aq-eyebrow', { text: 'اختبر فهمك' });
    this.counter = make('p', 'aq-counter', { text: '' });
    head.appendChild(title);
    head.appendChild(this.counter);

    var bar = make('div', 'aq-bar', { role: 'progressbar', 'aria-label': 'تقدّم الأسئلة' });
    this.fill = make('div', 'aq-bar-fill');
    bar.appendChild(this.fill);

    this.body = make('div', 'aq-body');
    root.appendChild(head);
    root.appendChild(bar);
    root.appendChild(this.body);
    this.root = root;
    this.mount.appendChild(root);
  };

  Quiz.prototype.question = function (i) {
    return this.questions[i];
  };

  Quiz.prototype.show = function (i) {
    var self = this;
    var q = this.question(i);
    this.index = i;
    this.body.innerHTML = '';
    this.fill.style.width = Math.round((i / this.questions.length) * 100) + '%';
    this.counter.textContent = 'سؤال ' + (i + 1) + ' من ' + this.questions.length;
    this.root.setAttribute('aria-label', (this.quiz.title ? this.quiz.title + ' — ' : '') + 'سؤال ' + (i + 1) + ' من ' + this.questions.length);

    var card = make('div', 'aq-card');
    var eyebrow = 'سؤال ' + (i + 1);
    if (q.difficulty) eyebrow += ' · مستوى ' + q.difficulty + ' من 5';
    card.appendChild(make('p', 'aq-qmeta', { text: eyebrow }));
    card.appendChild(make('div', 'aq-prompt', { html: rich(q.prompt) }));
    if (q.code) card.appendChild(make('pre', 'aq-code', { dir: 'ltr', html: '<code>' + esc(q.code) + '</code>' }));

    var prior = this.saved.answers[q.id];
    var controls = make('div', 'aq-controls');
    var feedback = make('div', 'aq-feedback', { 'aria-live': 'polite' });
    var actions = make('div', 'aq-actions');

    if (isChoice(q)) {
      var multi = !!MULTI_TYPES[q.type];
      var list = make('div', 'aq-options', { role: multi ? 'group' : 'radiogroup' });
      if (multi) card.appendChild(make('p', 'aq-hintline', { text: 'اختر كل الإجابات الصحيحة.' }));
      var opts = asArray(q.options);
      var chosen = [];
      var buttons = opts.map(function (text, oi) {
        var b = make('button', 'aq-opt', { type: 'button', 'data-index': String(oi), 'aria-pressed': 'false' });
        b.appendChild(make('span', 'aq-key', { text: KEYS[oi % KEYS.length] }));
        b.appendChild(make('span', 'aq-opt-text', { html: rich(text).replace(/^<p>|<\/p>$/g, '') }));
        b.addEventListener('click', function () {
          if (b.disabled) return;
          if (multi) {
            var at = chosen.indexOf(oi);
            if (at === -1) chosen.push(oi);
            else chosen.splice(at, 1);
            b.classList.toggle('is-picked', at === -1);
            b.setAttribute('aria-pressed', at === -1 ? 'true' : 'false');
          } else {
            chosen = [oi];
            buttons.forEach(function (other, j) {
              other.classList.toggle('is-picked', j === oi);
              other.setAttribute('aria-pressed', j === oi ? 'true' : 'false');
            });
          }
          check.disabled = chosen.length === 0;
        });
        list.appendChild(b);
        return b;
      });
      card.appendChild(list);

      var check = make('button', 'aq-btn aq-primary', { type: 'button', text: 'تحقّق من الإجابة' });
      check.disabled = true;
      check.addEventListener('click', function () {
        if (!chosen.length) return;
        var ok = gradeChoice(q, chosen);
        buttons.forEach(function (b, j) {
          var want = asArray(q.answer).map(String).indexOf(String(j)) !== -1;
          b.disabled = true;
          if (want) b.classList.add('is-correct');
          else if (chosen.indexOf(j) !== -1) b.classList.add('is-wrong');
        });
        self.finish(q, ok, feedback, actions, check, prior);
      });
      actions.appendChild(check);
    } else {
      var longText = q.type === 'short-answer' || (q.prompt || '').length > 160;
      var field = longText
        ? make('textarea', 'aq-input', { rows: '3', dir: 'auto', placeholder: 'اكتب إجابتك…' })
        : make('input', 'aq-input', { type: 'text', dir: 'auto', placeholder: 'اكتب إجابتك…', autocomplete: 'off' });
      field.setAttribute('aria-label', 'إجابتك');
      card.appendChild(field);
      var submit = make('button', 'aq-btn aq-primary', { type: 'button', text: 'تحقّق من الإجابة' });
      submit.addEventListener('click', function () {
        var ok = gradeText(q, field.value);
        field.disabled = true;
        if (!ok && !self.saved.answers[q.id]) {
          self.attempts = (self.attempts || 0) + 1;
        }
        self.finish(q, ok, feedback, actions, submit, prior);
      });
      field.addEventListener('keydown', function (ev) {
        if (ev.key === 'Enter' && !longText) {
          ev.preventDefault();
          submit.click();
        }
      });
      actions.appendChild(submit);
    }

    if (q.hints && q.hints.length) {
      var hintBtn = make('button', 'aq-btn aq-ghost', { type: 'button', text: 'تلميح' });
      var hintBox = make('p', 'aq-hint', { hidden: 'hidden' });
      hintBtn.addEventListener('click', function () {
        var open = hintBox.hasAttribute('hidden');
        if (open) hintBox.innerHTML = rich(q.hints.join('\n'));
        if (open) hintBox.removeAttribute('hidden');
        else hintBox.setAttribute('hidden', 'hidden');
        hintBtn.textContent = open ? 'إخفاء التلميح' : 'تلميح';
      });
      controls.appendChild(hintBox);
      actions.appendChild(hintBtn);
    }

    card.appendChild(actions);
    card.appendChild(controls);
    card.appendChild(feedback);
    this.body.appendChild(card);

    // Restore a previously answered question.
    if (prior) {
      this.restore(q, prior, card, feedback, actions, buttons || null);
    }
    void self;
  };

  Quiz.prototype.restore = function (q, prior, card, feedback, actions, buttons) {
    var self = this;
    var note = make('p', 'aq-restored', { text: 'أجبت عن هذا السؤال سابقًا على هذا الجهاز.' });
    card.insertBefore(note, card.firstChild.nextSibling);
    if (prior.ok) {
      card.classList.add('is-done');
      if (buttons) {
        buttons.forEach(function (b, j) {
          b.disabled = true;
          if (asArray(q.answer).map(String).indexOf(String(j)) !== -1) b.classList.add('is-correct');
        });
      }
      var input = card.querySelector('.aq-input');
      if (input) {
        input.value = prior.given || '';
        input.disabled = true;
      }
      feedback.className = 'aq-feedback is-correct';
      feedback.innerHTML = '<strong>أجبت إجابة صحيحة سابقًا.</strong>' + (q.explanation ? rich(q.explanation) : '');
      this.nextButton(actions);
      return;
    }
    // Previously wrong: let them try again, with the "try again" affordance.
    var again = make('button', 'aq-btn', { type: 'button', text: 'حاول مرة أخرى' });
    again.addEventListener('click', function () {
      delete self.saved.answers[q.id];
      self.persist();
      self.show(self.index);
    });
    actions.appendChild(again);
  };

  Quiz.prototype.finish = function (q, ok, feedback, actions, trigger, prior) {
    var self = this;
    if (trigger) trigger.disabled = true;
    this.saved.answers[q.id] = { ok: ok, given: this.lastGiven(q), at: new Date().toISOString() };
    this.persist();

    feedback.className = 'aq-feedback ' + (ok ? 'is-correct' : 'is-wrong');
    var head = ok ? 'إجابة صحيحة.' : 'إجابة غير صحيحة.';
    var model = '';
    if (!ok && TEXT_TYPES[q.type] && asArray(q.answer).length) {
      model = '<p class="aq-model">الإجابة المتوقعة: <strong dir="auto">' + esc(asArray(q.answer)[0]) + '</strong></p>';
    }
    feedback.innerHTML = '<strong>' + head + '</strong>' + (q.explanation ? rich(q.explanation) : '') + model;

    if (!ok) {
      var again = make('button', 'aq-btn', { type: 'button', text: 'حاول مرة أخرى' });
      again.addEventListener('click', function () {
        delete self.saved.answers[q.id];
        self.persist();
        self.show(self.index);
      });
      actions.appendChild(again);
    }
    this.nextButton(actions);
    void prior;
  };

  Quiz.prototype.lastGiven = function (q) {
    var input = this.body.querySelector('.aq-input');
    if (input) return input.value;
    var picked = Array.prototype.map.call(this.body.querySelectorAll('.aq-opt.is-picked'), function (b) {
      return b.getAttribute('data-index');
    });
    return picked.join(',');
  };

  Quiz.prototype.nextButton = function (actions) {
    var self = this;
    var last = this.index === this.questions.length - 1;
    var btn = make('button', 'aq-btn aq-primary', { type: 'button', text: last ? 'عرض النتيجة' : 'السؤال التالي' });
    btn.addEventListener('click', function () {
      if (last) self.summary();
      else self.show(self.index + 1);
    });
    actions.appendChild(btn);
    btn.focus({ preventScroll: true });
  };

  Quiz.prototype.summary = function () {
    var self = this;
    this.fill.style.width = '100%';
    this.counter.textContent = 'النتيجة';
    this.body.innerHTML = '';
    var total = this.questions.length;
    var right = this.questions.filter(function (q) {
      var a = self.saved.answers[q.id];
      return a && a.ok;
    }).length;
    var card = make('div', 'aq-card aq-summary');
    card.appendChild(make('p', 'aq-qmeta', { text: 'النتيجة' }));
    card.appendChild(make('h3', 'aq-score', { text: right + ' من ' + total }));
    var pct = total ? Math.round((right / total) * 100) : 0;
    card.appendChild(make('p', 'aq-score-sub', { text: pct + '٪ إجابات صحيحة' }));

    var wrong = this.questions.filter(function (q) {
      var a = self.saved.answers[q.id];
      return !a || !a.ok;
    });
    if (wrong.length) {
      var list = make('ul', 'aq-wronglist');
      wrong.forEach(function (q, i) {
        var li = make('li');
        li.appendChild(make('span', 'aq-wrongnum', { text: String(i + 1) }));
        li.appendChild(make('span', 'aq-wrongtext', { html: rich(String(q.prompt || '').slice(0, 140)) }));
        list.appendChild(li);
      });
      card.appendChild(make('p', 'aq-hintline', { text: 'راجع هذه الأسئلة:' }));
      card.appendChild(list);
    }

    var actions = make('div', 'aq-actions');
    var restart = make('button', 'aq-btn aq-primary', { type: 'button', text: 'أعد المحاولة من البداية' });
    restart.addEventListener('click', function () {
      self.saved.answers = {};
      self.persist();
      self.show(0);
    });
    actions.appendChild(restart);
    if (wrong.length) {
      var retryWrong = make('button', 'aq-btn', { type: 'button', text: 'الأسئلة الخاطئة فقط' });
      retryWrong.addEventListener('click', function () {
        var ids = wrong.map(function (q) { return q.id; });
        self.questions = self.questions.filter(function (q) { return ids.indexOf(q.id) !== -1; });
        wrong.forEach(function (q) { delete self.saved.answers[q.id]; });
        self.persist();
        self.show(0);
      });
      actions.appendChild(retryWrong);
    }
    card.appendChild(actions);
    card.appendChild(make('p', 'aq-note', { text: 'تقدّمك محفوظ على جهازك فقط، بلا حساب ولا خادم.' }));
    this.body.appendChild(card);
  };

  /* ---------- boot ---------- */

  function fetchJson(url) {
    return fetch(url, { credentials: 'same-origin' }).then(function (res) {
      if (!res.ok) throw new Error('HTTP ' + res.status + ' ' + url);
      return res.json();
    });
  }

  function normalizeQuiz(raw, fallbackId) {
    var quiz = Array.isArray(raw) ? { questions: raw } : raw || {};
    if (!quiz.questions && Array.isArray(quiz.items)) quiz.questions = quiz.items;
    quiz.questions = (quiz.questions || []).filter(function (q) {
      return q && q.prompt && (q.answer != null);
    }).map(function (q, i) {
      if (!q.id) q.id = 'q' + (i + 1);
      if (!q.type) q.type = asArray(q.options).length ? 'multiple-choice' : 'short-answer';
      return q;
    });
    if (!quiz.id) quiz.id = fallbackId;
    return quiz;
  }

  function mountInline() {
    var nodes = Array.prototype.slice.call(document.querySelectorAll('[data-quiz]'));
    return Promise.all(nodes.map(function (node) {
      var url = node.getAttribute('data-quiz');
      var target = node;
      if (!url || node.hasAttribute('data-aq-mounted')) return null;
      return fetchJson(new URL(url, location.href).href)
        .then(function (raw) {
          var quiz = normalizeQuiz(raw, url);
          if (!quiz.questions.length) return null;
          new Quiz(quiz, target);
        })
        .catch(function (err) {
          node.setAttribute('data-aq-error', String(err && err.message || err));
        });
    }));
  }

  function pickHost(manifest) {
    var sel = (manifest && manifest.host) || CFG.host;
    var candidates = [sel, '[data-quiz-host]', '.markdown', 'article .content', 'main article', 'article', 'main'];
    for (var i = 0; i < candidates.length; i++) {
      if (!candidates[i]) continue;
      var node = document.querySelector(candidates[i]);
      if (node) return node;
    }
    return null;
  }

  function pathKey(pathname) {
    var p = pathname.replace(/index\.html$/, '');
    if (p.charAt(p.length - 1) !== '/') p += '/';
    return p;
  }

  function mountManifest() {
    if (!BASE || CFG.manifest === false) return Promise.resolve();
    var url = CFG.manifest || (BASE + 'manifest.json');
    var here = pathKey(location.pathname);
    return fetchJson(url).then(function (manifest) {
      var quizzes = manifest.quizzes || {};
      var match = null;
      Object.keys(quizzes).forEach(function (key) {
        var k = pathKey(key);
        if (match) return;
        if (here === k || here.slice(-k.length) === k) match = { key: k, file: quizzes[key] };
      });
      if (!match) return null;
      var host = pickHost(manifest);
      if (!host) return null;
      var box = make('div', 'aq-mount');
      host.appendChild(box);
      return fetchJson(new URL(match.file, new URL(url, location.href)).href).then(function (raw) {
        var quiz = normalizeQuiz(raw, match.key);
        if (!quiz.questions.length) return null;
        new Quiz(quiz, box);
      });
    }).catch(function () {
      /* no manifest on this site: fine, inline quizzes still work */
      return null;
    });
  }

  function boot() {
    mountInline();
    mountManifest();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();

  window.ArabicQuiz = { norm: norm, rich: rich, gradeChoice: gradeChoice, gradeText: gradeText, Quiz: Quiz };
})();
