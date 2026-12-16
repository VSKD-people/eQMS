/* Amendment requests (meeting of 1 December 2026): the register, one request, raising one from a document, the
   decision (owner or Quality Manager), and Documents → Reviews due. State changes go through Q.wf.ar (engine.js). */
(function (Q) {
  'use strict';
  var h = Q.h;
  var AR = function () { return Q.wf.ar; };
  var VIEWS = [['open', 'Open', ['Requested', 'In progress']], ['completed', 'Completed', ['Completed']], ['rejected', 'Rejected or withdrawn', ['Rejected', 'Withdrawn']], ['all', 'All', null]];

  function prChip(p) { return p === 1 ? Q.chip('Priority 1', 'chip-overdue') : Q.chip('Priority 2', 'chip-outline'); }
  function raiser(a) { return a.raisedBy ? Q.fullName(a.raisedBy) : 'System (periodic review due)'; }
  function visible(a) { var d = Q.S.docs[a.doc]; return !!d && Q.canSee(d); }
  function short(t, n) { return t.length > n ? t.slice(0, n) + '…' : t; }
  Q.arLink = function (id) { var a = Q.S.amendments[id]; return a ? h`<a href="#/amendments/${a.id}">${a.id}</a>` : h`<span>${id}</span>`; };

  // ---------- Register ----------
  Q.views.amendments = function (p, q) {
    var view = VIEWS.find(function (v) { return v[0] === q.tab; }) || VIEWS[0];
    var docFilter = q.doc && Q.S.docs[q.doc] ? q.doc : '';
    var all = AR().list().filter(visible);
    var list = all.filter(function (a) { return (!view[2] || view[2].indexOf(a.state) >= 0) && (!docFilter || a.doc === docFilter); });
    var toDecide = list.filter(function (a) { return AR().canDecide(a); }).length;
    Q.reports.amendments = { title: 'Amendment requests · ' + view[1] + (docFilter ? ' · ' + docFilter : ''), file: 'amendment-requests', rows: function () {
      return [['Request', 'Document', 'Title', 'Version at request', 'Reason', 'Size', 'Priority', 'Raised by', 'Raised (UTC)', 'Target (UTC)', 'State', 'Overdue', 'Decided by', 'Decided (UTC)', 'Note', 'Makes the change', 'Reviewer', 'New version', 'Completed (UTC)', 'Description']].concat(
        list.slice().sort(Q.by('raisedAt', -1)).map(function (a) { return [a.id, a.doc, Q.S.docs[a.doc].title, a.verAtRequest, a.reason, a.size, a.priority, raiser(a), Q.fmtUtc(a.raisedAt), Q.fmtUtc(a.targetAt), a.state, AR().overdue(a) ? 'Yes' : '', a.decidedBy ? Q.fullName(a.decidedBy) : '', a.decidedAt ? Q.fmtUtc(a.decidedAt) : '', a.decisionNote || '', a.taskOwner ? Q.fullName(a.taskOwner) : '', a.reviewer ? Q.fullName(a.reviewer) : '', a.newVer || '', a.completedAt ? Q.fmtUtc(a.completedAt) : '', a.description]; }));
    } };
    return h`<div class="page-head"><div><h1>Amendment requests</h1><div class="sub">Requests to change a controlled document. A Quality Manager or the document’s owner approves or rejects each one; an approved request starts the new version.</div></div>
        ${Q.reportButtons('amendments')}</div>
      <div class="tabs" role="tablist">${VIEWS.map(function (v) { var on = v[0] === view[0]; var n = all.filter(function (a) { return (!v[2] || v[2].indexOf(a.state) >= 0) && (!docFilter || a.doc === docFilter); }).length; return h`<button class="tab ${on ? 'active' : ''}" role="tab" aria-selected="${on}" data-act="tab" data-tab="${v[0]}">${v[1]} · ${n}</button>`; })}</div>
      ${Q.tip('amendments', h`<b>Amendment requests.</b> Anyone except the auditor can ask for a document to change: open the document and choose <b>Request an amendment</b>. The owner, the owning group and the Quality Managers are told. The owner or a Quality Manager approves it (naming who makes the change and who reviews it, which starts the new version) or rejects it with a note. A periodic review due within ${Q.S.settings.reviewRequestDays || 30} days raises a request by itself.`)}
      ${docFilter ? h`<p class="small mb-8">Showing requests for ${docFilter}. <a href="#/amendments?tab=${view[0]}">Show every document</a></p>` : ''}
      ${toDecide ? h`<div class="callout mb-16" role="status"><strong>${Q.plural(toDecide, 'request')} waiting for your decision.</strong> Open a request to approve or reject it.</div>` : ''}
      ${Q.table({ id: 'ar-' + view[0], caption: 'Amendment requests', rows: list.map(function (a) { return Object.assign({ who: raiser(a), late: AR().overdue(a) }, a); }), defaultSort: 'raisedAt', defaultDir: -1, href: function (a) { return '#/amendments/' + a.id; },
        empty: 'No requests here. Raise one from the document it’s about: Documents, open the document, then Request an amendment.',
        cols: [
          { key: 'id', label: 'Request', render: function (a) { return h`<a href="#/amendments/${a.id}"><b>${a.id}</b></a><div class="small muted">${short(a.description, 90)}</div>`; } },
          { key: 'doc', label: 'Document', render: function (a) { return h`<a href="#/documents/${a.doc}">${a.doc}</a> v${a.verAtRequest}<div class="small muted">${Q.S.docs[a.doc].title}</div>`; } },
          { key: 'reason', label: 'Reason', render: function (a) { return h`<span class="small">${a.reason}<div class="muted">${a.size}</div></span>`; } },
          { key: 'priority', label: 'Priority', render: function (a) { return prChip(a.priority); } },
          { key: 'raisedAt', label: 'Raised', render: function (a) { return h`<span class="small">${Q.fmtDate(a.raisedAt)}<div class="muted">${a.who}</div></span>`; } },
          { key: 'targetAt', label: 'Target', render: function (a) { return h`${Q.fmtDate(a.targetAt)}${a.late ? h`<div>${Q.chip('Overdue', 'chip-overdue')}</div>` : ''}`; } },
          { key: 'state', label: 'State', render: function (a) { var d = Q.S.docs[a.doc], nv = a.newVer && d.versions.find(function (x) { return x.v === a.newVer; }); return h`${Q.chip(a.state, a.state === 'Requested' ? 'chip-turn' : null)}${nv ? h`<div class="small muted">v${nv.v} · ${nv.state}</div>` : ''}${AR().canDecide(a) ? h`<div class="small"><a href="#/amendments/${a.id}">Decide</a></div>` : ''}`; } }
        ] })}
      <p class="small muted mt-16">Priority 1 requests have a target of ${Q.S.settings.amendTargets[1]} days and priority 2 of ${Q.S.settings.amendTargets[2]} days (Administration → Settings). A periodic review that falls due raises a request by itself; see <a href="#/documents/reviews">Reviews due</a>. If a new version becomes Effective before anyone decides on that request, the review closes and the request is withdrawn.</p>`;
  };

  // ---------- One request ----------
  Q.views.amendment = function (p) {
    var a = Q.S.amendments[p.id];
    if (!a) return Q.views.notFound();
    var d = Q.S.docs[a.doc];
    if (!visible(a)) return h`<div class="card card-pad"><h1>${a.id} is about a ${d.classification} document</h1><p class="muted">You need ${d.classification} clearance or named access to open it.</p><a class="btn" href="#/amendments">Back to amendment requests</a></div>`;
    var steps = a.state === 'Rejected' || a.state === 'Withdrawn' ? ['Requested', a.state] : ['Requested', 'In progress', 'Completed'];
    var nv = a.newVer && d.versions.find(function (x) { return x.v === a.newVer; });
    var canDecide = AR().canDecide(a);
    var trail = Q.S.audit.filter(function (e) { return e.objectId === a.doc && e.summary.indexOf(a.id) >= 0; }).slice().reverse();
    return h`<nav class="breadcrumb" aria-label="Breadcrumb"><a href="#/amendments">Amendment requests</a><span>/</span><span>${a.id}</span></nav>
      <div class="page-head"><div style="min-width:0"><div class="record-meta"><span>Amendment request · ${a.id}</span>${prChip(a.priority)}<span class="chip chip-outline">${a.size}</span>${AR().overdue(a) ? Q.chip('Overdue', 'chip-overdue') : ''}</div>
        <h1><a href="#/documents/${d.id}">${d.id}</a> ${d.title}</h1></div>
        ${canDecide ? h`<div class="btn-row"><button class="btn btn-primary" data-act="ar-decide" data-id="${a.id}">Decide</button></div>` : ''}</div>
      <div class="card mb-16">${Q.stepper(steps, a.state, null, { allDone: a.state === 'Completed' })}</div>
      <div class="split"><div class="stack" style="min-width:0">
        <div class="card card-pad"><div class="label mb-8">What’s asked</div><p style="white-space:pre-wrap;margin-top:0">${a.description}</p>
          <p class="small muted" style="margin-bottom:0">${a.reason} · raised by ${raiser(a)} on ${Q.fmtDate(a.raisedAt)} against v${a.verAtRequest} · target ${Q.fmtDate(a.targetAt)}${a.review ? h` · for periodic review <a href="#/reviews/${a.review}">${a.review}</a>` : ''}</p></div>
        ${a.decidedAt ? h`<div class="card card-pad"><div class="label mb-8">Decision</div>
          <p style="margin-top:0"><b>${a.state === 'Rejected' ? 'Rejected' : 'Approved'}</b> by ${Q.fullName(a.decidedBy)} · ${Q.fmtUtc(a.decidedAt)}</p>
          ${a.decisionNote ? h`<p class="small" style="white-space:pre-wrap">${a.decisionNote}</p>` : ''}
          ${a.taskOwner ? h`<p class="small" style="margin-bottom:0">${Q.fullName(a.taskOwner)} makes the change${a.reviewer ? '; ' + Q.fullName(a.reviewer) + ' reviews it' : ''}.${nv ? h` New version: <a href="#/documents/${d.id}">v${nv.v}</a> (${nv.state}).` : ''}</p>` : ''}
          ${a.completedAt ? h`<p class="small muted" style="margin-bottom:0">Completed ${Q.fmtUtc(a.completedAt)}: the new version is Effective.</p>` : ''}</div>` : ''}
        ${a.withdrawnAt ? h`<div class="card card-pad"><div class="label mb-8">Withdrawn</div><p style="margin-top:0"><b>Withdrawn</b> by the system · ${Q.fmtUtc(a.withdrawnAt)}</p>${a.decisionNote ? h`<p class="small" style="white-space:pre-wrap;margin-bottom:0">${a.decisionNote}</p>` : ''}</div>` : ''}
        ${!canDecide && a.state === 'Requested' ? h`<div class="callout"><strong>Waiting for a decision</strong> from the document’s owner (${Q.fullName(d.owner)}) or a Quality Manager.${a.raisedBy === Q.S.session.userId ? ' You’ll be told when it’s decided.' : ''}</div>` : ''}
        <div class="card card-pad"><div class="label mb-8">Audit trail for ${a.id}</div>
          ${trail.length ? h`<div class="timeline">${trail.map(function (e) { return h`<div class="ev"><b>${e.actor === 'system' ? 'System' : Q.fullName(e.actor)}</b> · ${e.summary}<span class="when">${Q.fmtDateTime(e.at)}</span></div>`; })}</div>` : h`<p class="small muted">No entries yet.</p>`}
          <p class="small muted" style="margin-bottom:0">Raising, the decision, completion and withdrawal are logged against ${d.id}.</p></div>
      </div>
      <aside class="context" aria-label="Request details"><div class="card ctx-card"><span class="label">Details</span><dl class="dl">
        <div><dt>State</dt><dd>${Q.chip(a.state, a.state === 'Requested' ? 'chip-turn' : null)}</dd></div>
        <div><dt>Document</dt><dd><a href="#/documents/${d.id}">${d.id}</a> v${a.verAtRequest}</dd></div>
        <div><dt>Reason</dt><dd>${a.reason}</dd></div><div><dt>Size</dt><dd>${a.size}</dd></div>
        <div><dt>Priority</dt><dd>${a.priority}</dd></div><div><dt>Target</dt><dd>${Q.fmtDate(a.targetAt)}</dd></div>
        <div><dt>Raised by</dt><dd>${raiser(a)}</dd></div><div><dt>Owner</dt><dd>${Q.name(d.owner)}</dd></div>
        <div><dt>Owning group</dt><dd>${d.group || '—'}</dd></div>
        ${a.taskOwner ? h`<div><dt>Making the change</dt><dd>${Q.name(a.taskOwner)}</dd></div>` : ''}
        ${a.reviewer ? h`<div><dt>Reviewer</dt><dd>${Q.name(a.reviewer)}</dd></div>` : ''}
      </dl></div></aside></div>`;
  };

  // ---------- Raise (from the document page) ----------
  Q.act['ar-raise'] = function (el) {
    var d = Q.S.docs[el.getAttribute('data-id')];
    if (!AR().canRaise(d)) { Q.toast(d.state === 'Obsolete' ? d.id + ' is obsolete.' : 'Your role can’t request amendments.', 'warn'); return; }
    Q.drawer.open({ kicker: d.id + ' · ' + d.title, title: 'Request an amendment', submitLabel: 'Send request',
      body: h`<div class="form-grid">
          <div class="field"><label for="ar-reason">Request type</label><select class="select" id="ar-reason" name="reason">${AR().REASONS.map(function (r) { return h`<option ${r === 'Process change' ? 'selected' : ''}>${r}</option>`; })}</select></div>
          <div class="field"><label for="ar-pri">Priority</label><select class="select" id="ar-pri" name="priority"><option value="1">1: urgent (target ${Q.S.settings.amendTargets[1]} days)</option><option value="2" selected>2: routine (target ${Q.S.settings.amendTargets[2]} days)</option></select></div></div>
        <fieldset class="mt-16"><legend>Size of change</legend>
          <label class="check"><input type="radio" name="size" value="Minor" checked> Minor: wording, layout or corrections</label>
          <label class="check"><input type="radio" name="size" value="Major"> Major: changes what people must do</label></fieldset>
        <div class="field mt-16"><label for="ar-desc">What needs to change, and why (required)</label><textarea class="textarea" id="ar-desc" name="description" maxlength="4000"></textarea></div>
        <p class="small muted mt-16">The owner (${Q.fullName(d.owner)})${d.group ? ', the ' + d.group + ' group' : ''} and the Quality Managers are told. The owner or a Quality Manager approves or rejects it. Approving it starts the new version.</p>`,
      submit: function (f, form) {
        if (!f.description || f.description.trim().length < 5) return Q.fieldError(form, 'description', 'Say what needs to change, and why.');
        var a; try { a = AR().raise(d.id, { reason: f.reason, priority: f.priority, size: f.size, description: f.description }); } catch (e) { Q.toast(e.message, 'warn'); return; }
        Q.drawer.close(); Q.toast(a.id + ' sent · the owner and Quality Managers were told'); Q.go('#/amendments/' + a.id);
      } });
  };

  // ---------- Decide (owner or Quality Manager) ----------
  Q.act['ar-decide'] = function (el) {
    var a = Q.S.amendments[el.getAttribute('data-id')], d = Q.S.docs[a.doc];
    var writers = Q.activeUsers().filter(function (u) { return u.roles.indexOf('auditor') < 0; });
    var reviewers = writers.filter(function (u) { return u.roles.indexOf('reviewer') >= 0 || u.roles.indexOf('author') >= 0; });
    var busy = d.state !== 'Effective';
    Q.drawer.open({ kicker: a.id + ' · ' + d.id, title: 'Decide on ' + a.id, submitLabel: 'Record decision',
      body: h`<div class="statement mb-16"><div class="small muted">${a.reason} · priority ${a.priority} · ${a.size.toLowerCase()} · raised by ${raiser(a)}</div><div>${a.description}</div></div>
        ${busy ? h`<div class="callout warn mb-16"><strong>${d.id} already has a version in progress (${d.state}).</strong> <span class="small">You can reject this request now; to approve it, finish or return that version first.</span></div>` : ''}
        <fieldset class="mb-16"><legend>Decision</legend>
          <label class="check"><input type="radio" name="decision" value="approve" ${busy ? 'disabled' : 'checked'}> Approve: start a ${a.size.toLowerCase()} version now</label>
          <label class="check"><input type="radio" name="decision" value="reject" ${busy ? 'checked' : ''}> Reject (a note is required)</label></fieldset>
        <div class="form-grid mb-16">
          <div class="field"><label for="ar-to">Who makes the change (if approved)</label><select class="select" id="ar-to" name="taskOwner"><option value="">Choose a person</option>${writers.map(function (u) { return h`<option value="${u.id}" ${u.id === d.owner ? 'selected' : ''}>${u.name} · ${u.title}</option>`; })}</select></div>
          <div class="field"><label for="ar-rv">Who reviews it (optional)</label><select class="select" id="ar-rv" name="reviewer"><option value="">Choose at submit</option>${reviewers.map(function (u) { return h`<option value="${u.id}">${u.name}</option>`; })}</select></div></div>
        <div class="field"><label for="ar-note">Note (required to reject)</label><textarea class="textarea" id="ar-note" name="note" placeholder="For example: agreed at the team meeting; or why no change is needed."></textarea></div>
        <p class="small muted mt-16">Your decision is recorded in VeQMS with your name and the time, and the person who raised it is told. It isn’t a signature: the new version is signed in Adobe Sign once it has been reviewed and approved.</p>`,
      submit: function (f, form) {
        var approve = f.decision === 'approve';
        if (!approve && (f.note || '').trim().length < 5) return Q.fieldError(form, 'note', 'Say why the request is rejected.');
        if (approve && !f.taskOwner) return Q.fieldError(form, 'taskOwner', 'Choose who makes the change.');
        if (approve && f.reviewer && f.reviewer === f.taskOwner) return Q.fieldError(form, 'reviewer', 'The reviewer must be someone other than the person making the change.');
        try { AR().decide(a.id, { approve: approve, note: f.note, taskOwner: f.taskOwner, reviewer: f.reviewer }); } catch (e) { Q.toast(e.message, 'warn'); return; }
        Q.drawer.close(); Q.toast(approve ? a.id + ' approved · ' + d.id + ' v' + a.newVer + ' started for ' + Q.fullName(a.taskOwner) : a.id + ' rejected · ' + (a.raisedBy ? Q.fullName(a.raisedBy) + ' was told' : 'logged')); Q.refresh();
      } });
  };

  // ---------- Documents → Reviews due ----------
  // Documents due for their periodic review, soonest first, with the amendment request covering each: the report the
  // quality lead pulls from KSTARRS today.
  var WINDOWS = [['', 'Every open review'], ['0', 'Overdue only'], ['30', 'Overdue or due within 30 days'], ['90', 'Overdue or due within 90 days'], ['180', 'Overdue or due within 6 months'], ['365', 'Overdue or due within 12 months']];
  function daysText(n) { return n < 0 ? (-n) + ' day' + (n === -1 ? '' : 's') + ' overdue' : n === 0 ? 'Due today' : 'In ' + n + ' day' + (n === 1 ? '' : 's'); }
  Q.reviewsDue = function (q) {
    q = q || {};
    var days = Q.S.settings.reviewRequestDays || 30;
    return Object.keys(Q.S.reviews).map(function (k) { return Q.S.reviews[k]; }).filter(function (r) {
      var d = Q.S.docs[r.doc];
      if (r.state !== 'Open' || !d || d.state === 'Obsolete' || !Q.canSee(d)) return false;
      if (q.type && d.docType !== q.type) return false;
      if (q.within !== undefined && q.within !== '' && Q.daysFromToday(r.due) > +q.within) return false;
      return true;
    }).sort(Q.by('due')).map(function (r) {
      var d = Q.S.docs[r.doc], n = Q.daysFromToday(r.due), ev = Q.effVer(d);
      var cover = AR().list().filter(function (a) { return a.review === r.id; })[0] || AR().list().filter(function (a) { return a.doc === r.doc && AR().isOpen(a); })[0] || null;
      return { r: r, d: d, n: n, ev: ev, issued: Q.firstIssued(d), status: n < 0 ? 'Overdue' : n <= days ? 'Due soon' : 'Upcoming', cover: cover, forReview: !!cover && cover.review === r.id };
    });
  };
  Q.views.reviewsDue = function (p, q) {
    var within = WINDOWS.some(function (w) { return w[0] === q.within; }) ? q.within : '';
    var type = Q.DOC_TYPES.some(function (t) { return t.type === q.type; }) ? q.type : '';
    var list = Q.reviewsDue({ within: within, type: type }), days = Q.S.settings.reviewRequestDays || 30;
    var count = function (s) { return list.filter(function (x) { return x.status === s; }).length; };
    Q.reports.reviewsDue = { title: 'Reviews due' + (within ? ' · ' + WINDOWS.find(function (w) { return w[0] === within; })[1].toLowerCase() : '') + (type ? ' · ' + type : ''), file: 'reviews-due', intro: 'Open periodic reviews, soonest first, with the amendment request covering each.', rows: function () {
      return [['Document', 'Title', 'Type', 'Owner', 'Owning group', 'Effective version', 'First issued (UTC)', 'Review', 'Review due (UTC)', 'Days left', 'Status', 'Amendment request', 'Request state']].concat(list.map(function (x) {
        return [x.d.id, x.d.title, x.d.docType, Q.fullName(x.d.owner), x.d.group || '', x.ev ? x.ev.v : '', x.issued ? Q.fmtUtc(x.issued) : '', x.r.id, Q.fmtUtc(x.r.due), x.n, x.status, x.cover ? x.cover.id : '', x.cover ? x.cover.state : ''];
      }));
    } };
    return h`<nav class="breadcrumb" aria-label="Breadcrumb"><a href="#/documents">Documents</a><span>/</span><span>Reviews due</span></nav>
      <div class="page-head"><div><h1>Reviews due</h1><div class="sub">Documents due for their periodic review, soonest first · ${list.length} shown</div></div>${Q.reportButtons('reviewsDue')}</div>
      <div class="toolbar" role="search">
        <select class="select" data-change="qfilter" data-key="within" aria-label="When">${WINDOWS.map(function (w) { return h`<option value="${w[0]}" ${within === w[0] ? 'selected' : ''}>${w[1]}</option>`; })}</select>
        <select class="select" data-change="qfilter" data-key="type" aria-label="Type"><option value="">All types</option>${Q.DOC_TYPES.map(function (t) { return h`<option ${type === t.type ? 'selected' : ''}>${t.type}</option>`; })}</select></div>
      <div class="grid-4 mb-16">
        <div class="card kpi"><div class="kpi-label">Overdue</div><div class="kpi-value" style="${count('Overdue') ? 'color:var(--overdue)' : ''}">${count('Overdue')}</div></div>
        <div class="card kpi"><div class="kpi-label">Due within ${days} days</div><div class="kpi-value">${count('Due soon')}</div></div>
        <div class="card kpi"><div class="kpi-label">Later</div><div class="kpi-value">${count('Upcoming')}</div></div>
        <div class="card kpi"><div class="kpi-label">Without a request</div><div class="kpi-value">${list.filter(function (x) { return !x.cover; }).length}</div></div></div>
      ${list.length ? h`<div class="table-wrap"><table class="t"><caption class="sr-only">Documents due for review</caption>
        <thead><tr><th scope="col">Document</th><th scope="col">Type</th><th scope="col">Owner</th><th scope="col">Effective</th><th scope="col">Review due</th><th scope="col">Amendment request</th></tr></thead>
        <tbody>${list.map(function (x) {
          return h`<tr><td class="id"><a href="#/documents/${x.d.id}">${x.d.id}</a><div class="small muted">${x.d.title}</div></td>
            <td class="small">${x.d.docType}</td>
            <td class="small">${Q.fullName(x.d.owner)}${x.d.group ? h`<div class="muted">${x.d.group}</div>` : ''}</td>
            <td class="small">${x.ev ? 'v' + x.ev.v : '—'}${x.issued ? h`<div class="muted">issued ${Q.fmtDate(x.issued)}</div>` : ''}</td>
            <td>${Q.fmtDate(x.r.due)}<div>${Q.chip(daysText(x.n), x.status === 'Overdue' ? 'chip-overdue' : x.status === 'Due soon' ? 'chip-due' : 'chip-outline')}</div><div class="small muted"><a href="#/reviews/${x.r.id}">${x.r.id}</a></div></td>
            <td>${x.cover ? h`${Q.arLink(x.cover.id)} ${Q.chip(x.cover.state, x.cover.state === 'Requested' ? 'chip-turn' : null)}${x.forReview ? '' : h`<div class="small muted">Open request on this document</div>`}`
              : h`<span class="small muted">None yet${x.status === 'Upcoming' ? ': one is raised ' + days + ' days before' : ''}${AR().canRaise(x.d) ? h` · <button class="btn-link" style="padding:0;min-height:0;font-size:13px" data-act="ar-raise" data-id="${x.d.id}">Request one</button>` : ''}</span>`}</td></tr>`;
        })}</tbody></table></div>` : Q.empty('No reviews due', within || type ? 'Nothing matches these filters. Choose “Every open review” to see them all.' : 'No document has an open periodic review. One is set when a version becomes Effective.')}
      <p class="small muted mt-16">The review period is set per document type in Administration → Settings (work instructions ${(Q.S.settings.reviewMonths || {})['Work instruction'] || 24} months, everything else ${Q.S.settings.defaultReviewMonths || 12}, to confirm). ${days} days before a review is due, the daily job raises an amendment request for it, unless the document already has an open one; approve it to start a new version, or reject it with a note if nothing needs to change. When a new version becomes Effective, its next review is scheduled and the earlier one closes as superseded (RULE-17).</p>`;
  };
})(window.Q);
