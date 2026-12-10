// 履修ガチ勢：取得済み単位と卒業要件の表示
// 取得済みは全学年・全学期の診断履歴から重複なく数える。
// 分類はバックエンド（backend/database/courses.csv）の項目名に合わせる。
(() => {
  'use strict';

  const D = window.RishuData;
  const requirements = D.parse(window.RISHU_REQUIREMENTS_CSV || '');
  const catalog = D.catalog;
  const norm = D.norm;
  const read = D.read;

  function node(tag, text, className) {
    const el = document.createElement(tag);
    if (text !== undefined) el.textContent = text;
    if (className) el.className = className;
    return el;
  }

  // 講義CSVの列「科目区分１」「科目区分２」と、卒業要件CSVの列「科目区分」
  // は同名とは限らない。分類の階層をそろえて比較する。
  function requirementCategory(course) {
    const education = course['教育区分'];
    const primary = course['科目区分１'] || course['科目区分'];
    const secondary = course['科目区分２'] || course['詳細区分'];

    if (education === '教養教育') {
      if (secondary === '思想と倫理') return '思想と論理';
      if (secondary === '沖縄理解') return '沖縄理解科目';
      return secondary;
    }
    if (education === '専門教育') {
      if (primary === '専門総合演習') return '専門総合科目';
      return primary;
    }
    // 自由選択の充当科目を決める規則はマスターにないため自動算入しない。
    return '';
  }

  function matchesRequirement(course, requirement) {
    return course['教育区分'] === requirement['教育区分'] &&
      norm(requirementCategory(course)) === norm(requirement['科目区分']);
  }

  // 「同一科目を2学期で履修済み登録」「4単位科目を2枠に配置」しても二重計上しない。
  function uniqueCredits(courses) {
    const seen = new Set();
    let total = 0;
    for (const course of courses) {
      const key = course.course_id || norm(course.name);
      if (!key || seen.has(key)) continue;
      seen.add(key);
      total += Number(course.credits) || 0;
    }
    return total;
  }

  function progress(required, acquired, planned) {
    const track = node('div', undefined, 'rishu-credit-track');
    const acquiredBar = node('span', undefined, 'rishu-credit-earned');
    const plannedBar = node('span', undefined, 'rishu-credit-planned');
    const acquiredPct = required ? Math.min(100, 100 * acquired / required) : 0;
    const plannedPct = required ? Math.min(100 - acquiredPct, 100 * planned / required) : 0;
    acquiredBar.style.width = acquiredPct + '%';
    plannedBar.style.width = plannedPct + '%';
    track.append(acquiredBar, plannedBar);
    return track;
  }

  function render() {
    const root = document.getElementById('requirements');
    const summary = document.getElementById('summary');
    const legend = document.getElementById('legend');
    if (!root || !summary) return;

    root.replaceChildren();
    legend?.replaceChildren();

    const acquiredNames = D.completed();
    const planEntries = read('lectureCandidates', []);
    const plannedNames = new Set(
      (Array.isArray(planEntries) ? planEntries : [])
        .map(entry => norm(typeof entry === 'string' ? entry : entry?.name))
        .filter(name => name && !acquiredNames.has(name))
    );
    const acquired = catalog.filter(course => acquiredNames.has(norm(course.name)));
    const planned = catalog.filter(course => plannedNames.has(norm(course.name)));

    const earned = uniqueCredits(acquired);
    const plannedTotal = uniqueCredits(planned);
    const requiredTotal = requirements.reduce((sum, req) => sum + (Number(req['最低必要単位']) || 0), 0);

    const statGrid = node('div', undefined, 'rishu-overview');
    for (const [title, number] of [
      ['卒業必要単位', requiredTotal],
      ['取得済み', earned],
      ['履修予定', plannedTotal],
      ['不足', Math.max(0, requiredTotal - earned)]
    ]) {
      const card = node('div', undefined, 'rishu-stat');
      card.append(node('small', title), node('strong', String(number)));
      statGrid.append(card);
    }
    summary.replaceChildren(statGrid);
    const mainTrack = progress(requiredTotal, earned, plannedTotal);
    mainTrack.style.height = '18px';
    summary.append(mainTrack, node('p',
      `取得進捗 ${requiredTotal ? Math.min(100, Math.round(100 * earned / requiredTotal)) : 0}%（履修予定は取得済みに含めません）`,
      'rishu-note'));

    if (legend) {
      const legendBody = node('div', undefined, 'rishu-credit-legend');
      legendBody.append(node('span', '■ 青：取得済み'), node('span', '▨ 黒の斜線：履修予定'));
      legend.append(legendBody);
    }

    const educations = [...new Set(requirements.map(req => req['教育区分']))];
    for (const education of educations) {
      const categoryRequirements = requirements.filter(req => req['教育区分'] === education);
      const inCategory = course => categoryRequirements.some(req => matchesRequirement(course, req));
      const categoryEarned = uniqueCredits(acquired.filter(inCategory));
      const categoryPlanned = uniqueCredits(planned.filter(inCategory));
      const required = categoryRequirements.reduce((sum, req) => sum + (Number(req['最低必要単位']) || 0), 0);

      const group = node('details', undefined, 'rishu-credit-category');
      group.open = true;
      group.append(node('summary',
        `${education}　必要 ${required}単位 ／ 取得 ${categoryEarned} ／ 予定 ${categoryPlanned} ／ 不足 ${Math.max(0, required - categoryEarned)}`));

      for (const requirement of categoryRequirements) {
        const minCredits = Number(requirement['最低必要単位']) || 0;
        const matchedAcquired = acquired.filter(course => matchesRequirement(course, requirement));
        const matchedPlanned = planned.filter(course => matchesRequirement(course, requirement));
        const acquiredCredits = uniqueCredits(matchedAcquired);
        const plannedCredits = uniqueCredits(matchedPlanned);

        const item = node('div', undefined, 'rishu-credit-sub');
        item.append(node('strong', requirement['科目区分']));
        if (requirement['追加条件']) {
          item.append(node('span', requirement['追加条件'], 'rishu-credit-condition'));
        }
        item.append(node('p',
          `必要 ${minCredits}単位 ／ 取得 ${acquiredCredits}単位 ／ 履修予定 ${plannedCredits}単位 ／ 不足 ${Math.max(0, minCredits - acquiredCredits)}単位`,
          'rishu-note'));
        if (education === '自由選択') {
          item.append(node('p', '※ 自由選択への算入可否は自動判定していません。', 'rishu-note'));
        }
        item.append(progress(minCredits, acquiredCredits, plannedCredits));
        group.append(item);
      }
      root.append(group);
    }

    // 講義名が変わったときは、勝手に単位を加算せず、未照合の科目名を知らせる。
    const matchedNames = new Set(catalog.map(course => norm(course.name)));
    const missing = new Set();
    for (const entry of D.history()) {
      const subjects = entry?.subjects || entry?.selectedLectures || entry?.lectures || [];
      if (!Array.isArray(subjects)) continue;
      for (const item of subjects) {
        const name = typeof item === 'string' ? item : (item?.name || item?.course_name || item?.['講義名']);
        if (name && !matchedNames.has(norm(name))) missing.add(String(name));
      }
    }
    if (missing.size) {
      const warning = node('p',
        `講義データと照合できない取得済み科目があります（単位には未算入）：${[...missing].join('、')}。科目名を確認してください。`,
        'rishu-note');
      root.prepend(warning);
    }

    const notice = document.querySelector('#requirements')?.nextElementSibling;
    if (notice?.classList.contains('notice')) {
      notice.textContent = '※ 卒業要件CSVの最低必要単位を基準に表示しています。取得済みの同じ講義は1回だけ数えます。自由選択への算入、必修内訳など最終的な卒業判定は大学の正式な履修記録で確認してください。';
    }
  }

  document.addEventListener('DOMContentLoaded', () => {
    render();
    window.RishuBackend.load().then(render);
  });
  document.addEventListener('rishu:datachange', render);
  window.addEventListener('storage', render);
})();
