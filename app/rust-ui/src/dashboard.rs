use crate::icons::icon;
use leptos::prelude::*;
use serde::Deserialize;
use std::{cmp::Reverse, collections::HashMap};

#[derive(Clone, Deserialize)]
struct Course {
    id: String,
    code: String,
    title: String,
    instructor: String,
    count: u32,
    tests: u32,
    seen: u32,
    last: u64,
    #[serde(default)]
    latest: Option<u32>,
}

#[derive(Clone, Deserialize)]
struct Resume {
    id: String,
    title: String,
    code: String,
    answered: u32,
    total: u32,
}

#[derive(Clone, Deserialize)]
pub struct Dashboard {
    #[serde(default)]
    student: bool,
    courses: Vec<Course>,
    favorite: String,
    resume: Option<Resume>,
    completed: u32,
    correct: u64,
    answered: u64,
}

fn grouped(n: u64) -> String {
    if n < 1000 {
        n.to_string()
    } else {
        format!("{},{:03}", grouped(n / 1000), n % 1000)
    }
}

fn percent(n: u64, total: u64) -> u64 {
    if total == 0 {
        return 0;
    }
    (n.min(total) * 100 + total / 2) / total
}

fn stat(glyph: &'static str, name: &'static str, value: String) -> impl IntoView {
    view! {<div><span class="stat-icon">{icon(glyph)}</span>
    <div><small>{name}</small><strong>{value}</strong></div></div>}
}

fn track(c: &Course) -> &'static str {
    if c.code.starts_with("GCP-") { "Google Cloud" }
    else if c.code.starts_with("K8S-") || matches!(c.code.as_str(),"CKA"|"CKS"|"KCNA"|"KCSA"|"CKAD") { "Kubernetes" }
    else if c.code.starts_with("CC") && c.title.contains("Claude") { "Claude" }
    else if c.title.contains("AWS") || matches!(c.code.split('-').next().unwrap_or_default(),
        "AIB"|"AIP"|"CLF"|"SAA"|"SAP"|"AIF"|"DEA"|"DOP"|"DVA"|"MLA"|"SCS"|"SOA") { "AWS" }
    else { "Other" }
}

fn card(c: Course) -> impl IntoView {
    let (class, word) = match track(&c) {
        "Google Cloud" => ("gcloud","GCP"),
        "Kubernetes" => ("kube","K8s"),
        "Claude" => ("claude","✳"),
        "AWS" => ("aws","AWS"),
        _ => ("custom",""),
    };
    let title = c
        .title
        .strip_prefix("AWS Certified ")
        .or_else(|| c.title.strip_prefix("AWS "))
        .unwrap_or(&c.title)
        .trim_start_matches("[NEW] ")
        .replacen("Claude Certified ", "Claude ", 1);
    let byline = if c.instructor.is_empty() {
        "Course collection".to_owned()
    } else {
        c.instructor
    };
    let pc = percent(c.seen.into(), c.count.into());
    let (label, width) = if c.seen > 0 && pc == 0 {
        ("<1%".to_owned(), 1)
    } else {
        (format!("{pc}%"), pc)
    };
    let state = c.latest.map(|s|format!("Last score {s}%"))
        .or_else(|| (c.last>0).then(|| "In progress".to_owned()));
    view! {
        <article class="course-line">
          <span class=format!("book-cover {class}") aria-hidden="true"><span>{word}{word.is_empty().then(||icon("book"))}</span></span>
          <div class="course-title">
            <div class="course-key">{c.code}{state.map(|s|view!{<span>{s}</span>})}</div>
            <h3><button type="button" class="course-name" data-id=c.id.clone() data-action="course">{title}</button></h3>
            <div class="byline">{byline}</div>
          </div>
          <div class="course-volume">
            <span>{c.tests}{if c.tests==1 {" test"}else{" tests"}}</span>
            <span>{grouped(c.count.into())}{if c.count==1 {" question"}else{" questions"}}</span>
          </div>
          {(c.seen>0).then(||view!{
            <div class="studied"><div class="bar" role="progressbar" aria-label="Questions covered" aria-valuenow=pc.to_string() aria-valuemax="100"><i style:width=format!("{width}%")></i></div><span>{label}" covered"</span></div>
          })}
          <div class="course-actions">
            <button type="button" data-id=c.id.clone() data-action="course" disabled=c.count==0>{icon("target")}"Practice"</button>
            <button type="button" data-id=c.id data-action="course-mock" disabled=c.count==0>{icon("mock")}"Mock exam"</button>
          </div>
        </article>
    }
}

fn study_action(data: &Dashboard) -> impl IntoView + use<> {
    let ready: Vec<_> = data.courses.iter().filter(|c| c.count > 0).collect();
    let selected = ready
        .iter()
        .find(|c| c.id == data.favorite)
        .or_else(|| ready.first());
    let warm_count = RwSignal::new(selected.map(|c| c.count.min(10)).unwrap_or_default());
    let mut codes = HashMap::new();
    for c in &ready {
        *codes.entry(&c.code).or_insert(0u32) += 1;
    }
    let sizes: HashMap<_, _> = ready
        .iter()
        .map(|c| (c.id.clone(), c.count.min(10)))
        .collect();
    let body = if let Some(a) = data.resume.clone() {
        view!{
            <div class="session-copy">
              <div class="session-kicker">"Continue studying"</div>
              <h2>{if a.title.contains(&a.code) {a.title} else {format!("{} · {}",a.code,a.title)}}</h2>
              <p>{format!("{} of {} answered",a.answered,a.total)}</p>
              <div class="bar" role="progressbar" aria-label="Session progress"
                aria-valuenow=a.answered.to_string() aria-valuemax=a.total.to_string()>
                <i style:width=format!("{}%",percent(a.answered.into(),a.total.into()))></i>
              </div>
            </div>
            <div class="session-controls">

              <button class="btn primary" data-action="resume" aria-label="Resume session" data-id=a.id>"Resume "{icon("arrow")}</button>
            </div>
        }.into_any()
    } else if let Some(default) = selected {
        let options = ready
            .iter()
            .map(|c| {
                let mut label = c.code.clone();
                if codes[&c.code] > 1 {
                    label.push_str(" · ");
                    label.push_str(if c.instructor.is_empty() {
                        &c.title
                    } else {
                        c.instructor.split(" and ").next().unwrap_or_default()
                    });
                }
                view! {<option value=c.id.clone() selected=c.id==default.id>{label}</option>}
            })
            .collect_view();
        view!{
            <div class="session-copy">
              <h2>"Quick practice"</h2>
              <p>{move ||format!("{} random {} with instant feedback",warm_count.get(),if warm_count.get()==1{"question"}else{"questions"})}</p>
            </div>
            <div class="session-controls">
              <select aria-label="Quick practice course" id="quick" on:change=move |ev|{
                 if let Some(size)=sizes.get(&event_target_value(&ev)){warm_count.set(*size)}
              }>{options}</select>
              <button class="btn primary" data-action="warm">"Start practice "{icon("arrow")}</button>
            </div>
        }.into_any()
    } else if data.student {
        view! {<h2>"Waiting for questions"</h2><p>"Your courses have no available questions yet."</p>}.into_any()
    } else {
        view! {<h2>"Ready for a warm-up?"</h2><p>"Create your first test to start practicing."</p>
        <button class="btn primary" data-action="manage">"Manage courses"</button>}
        .into_any()
    };
    view! {<section class="study-action" aria-label="Study session">{body}</section>}
}

// Search and sorting cover the whole library. Only mount the cards in view.
fn pager(page: RwSignal<usize>, pages: Memo<usize>, bottom: bool) -> impl IntoView {
    let change = move |next: usize| {
        page.set(next.min(pages.get_untracked().saturating_sub(1)));
        if bottom {
            if let Some(library) = document().get_element_by_id("library") {
                library.scroll_into_view();
            }
        }
    };
    view! {
        <nav class="course-pager" aria-label={if bottom {"More courses"} else {"Course pages"}}
            hidden=move || { pages.get() <= 1 }>
            <button type="button" aria-label="Previous courses" disabled=move ||page.get()==0
              on:click=move |_|change(page.get_untracked().saturating_sub(1))>{icon("chevron")}</button>
            <select aria-label="Jump to course page"
              on:change=move |ev| { if let Ok(n) = event_target_value(&ev).parse::<usize>() { change(n) } }>
              {move || {
                  let total=pages.get();
                  (0..total).map(move |i|view!{
                      <option value=i.to_string() prop:selected=move ||page.get()==i>
                        {format!("{} / {}", i+1, total)}
                      </option>
                  }).collect_view()
              }}
            </select>
            <button type="button" aria-label="Next courses" disabled=move ||{page.get()+1>=pages.get()}
              on:click=move |_|change(page.get_untracked()+1)>{icon("chevron")}</button>
        </nav>
    }
}

#[component]
pub fn Overview(data: Dashboard) -> impl IntoView {
    if data.student && data.courses.is_empty() {
        return view! {<div class="panel empty">{icon("book")}<h2>"No courses assigned yet"</h2>
        <p>"Your administrator can share a course with you. Sign in again after they grant access."</p>
        <button data-action="settings" class="btn primary">"Account settings"</button></div>}.into_any();
    }
    if data.courses.is_empty() {
        return view! {<div class="panel empty">{icon("book")}<h2>"Your library is empty"</h2>
        <p>"Add a course or restore one from the manager."</p>
        <button data-action="manage" class="btn primary">"Manage courses"</button></div>}
        .into_any();
    }
    let in_progress=data.resume.is_some();
    let expanded=RwSignal::new(false);
    let action = study_action(&data);
    let total = data.courses.iter().map(|c| c.count as u64).sum();
    let accuracy = if data.answered == 0 {
        "—".to_owned()
    } else {
        format!("{}%", percent(data.correct, data.answered))
    };
    let count = data.courses.len();
    let query = RwSignal::new(String::new());
    let order = RwSignal::new(String::new());
    let category = RwSignal::new("All");
    let page = RwSignal::new(0usize);
    let size = if window().inner_width().ok().and_then(|v| v.as_f64()).unwrap_or(0.) <= 1020. {
        6
    } else {
        12
    };
    let tracks = ["All","AWS","Google Cloud","Kubernetes","Claude","Other"];
    let tabs = tracks.into_iter().filter_map(|group| {
        let n = if group=="All" { count } else { data.courses.iter().filter(|c|track(c)==group).count() };
        let short = match group { "Google Cloud" => "GCP", "Kubernetes" => "K8s", _ => group };
        (n>0).then(||view! {
          <button type="button" title=group aria-label=format!("{group} ({n})") aria-pressed=move||if category.get()==group {"true"} else {"false"} on:click=move|_|{page.set(0);category.set(group)}>
            <span class="track-full">{group}</span><span class="track-short">{short}</span><span class="track-total">{n}</span>
          </button>
        })
    }).collect_view();
    let index: Vec<_> = data
        .courses
        .into_iter()
        .map(|c| {
            let key = format!("{} {} {}", c.title, c.code, c.instructor).to_lowercase();
            (key, c)
        })
        .collect();
    let index = StoredValue::new(index);
    let filtered = Memo::new(move |_| index.with_value(|index| {
        let term = query.get();
        let tab = category.get();
        let mut matches: Vec<_> = index
            .iter().enumerate()
            .filter(|(_, (key, c))| (tab=="All" || track(c)==tab) && term.split_whitespace().all(|word|key.contains(word)))
            .map(|(i, (_, c))| (i,c))
            .collect();
        match order.get().as_str() {
            "name" => matches.sort_by_cached_key(|(_,c)| c.title.to_lowercase()),
            "recent" => matches.sort_by_key(|(_,c)| Reverse(c.last)),
            "new" => matches.retain(|(_,c)|c.last==0),
            "started" => {matches.retain(|(_,c)|c.last>0); matches.sort_by_key(|(_,c)| Reverse(c.last));},
            _ => {}
        }
        matches.into_iter().map(|(i,_)|i).collect::<Vec<_>>()
    }));
    let pages = Memo::new(move |_| filtered.with(|ids| ids.len().div_ceil(size)));
    let cards = move || filtered.with(|matches| {
        if matches.is_empty() {
            return view! {<p class="muted">"No matches. Change the filters or try an exam code or instructor name."</p>}
                .into_any();
        }
        matches.iter().skip(page.get() * size).take(size)
            .map(|i|card(index.with_value(|items|items[*i].1.clone())))
            .collect_view()
            .into_any()
    });
    view!{
        <div class="library-layout">
          <div class="library-main">
            <div class="library-tools" id="library">
              <div class="library-size">{count}{if count==1{" course"}else{" courses"}}<span>" · "{grouped(total)}" questions"</span></div>
              {pager(page,pages,false)}
              <div class="filters">
            <label class="search">{icon("search")}<input type="search" placeholder="Search courses" aria-label="Search courses"
              on:input=move |ev|{page.set(0);query.set(event_target_value(&ev).trim().to_lowercase())}/></label>
            <label class="course-sort">
            <svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M4 7h16M7 12h10M10 17h4"/>
            </svg>
            <select id="sort" aria-label="Sort courses" on:change=move |ev|{page.set(0);order.set(event_target_value(&ev))}>
              <option value="default">"Sort"</option><option value="name">"Name A–Z"</option><option value="recent">"Recently studied"</option>
              <option value="started">"Started only"</option><option value="new">"Not started"</option>
            </select></label>
        </div></div>
        <div class="course-tabs" role="group" aria-label="Filter courses by certification">{tabs}</div>
        <div id="cards" class="course-list">{cards}</div>
        {pager(page,pages,true)}
          </div>
          <aside class="study-desk" class:continued=in_progress class:expanded=move || expanded.get() aria-label="My study">
            <button type="button" class="desk-toggle" aria-controls="desk-tools"
              aria-expanded=move || if expanded.get() {"true"} else {"false"}
              on:click=move |_|expanded.update(|v|*v=!*v)>
                {icon("spark")}<span>{if in_progress {"In progress"}else{"Quick practice"}}</span>{icon("chevron")}
            </button>
            <div id="desk-tools">
              {action}
              <div class="progress-summary">
                <div class="progress-title"><h2>"Progress"</h2><button type="button" data-action="chart">"Analytics"{icon("chevron")}</button></div>
                <div class="library-stats">
                  {stat("check","Completed",data.completed.to_string())}
                  {stat("target","Accuracy",accuracy)}
                </div>
                <button class="desk-link" data-action="history">{icon("history")}"Study history"{icon("chevron")}</button>
                <button class="desk-link" data-action="bookmark">{icon("bookmark")}"Bookmarks"{icon("chevron")}</button>
              </div>
            </div>
          </aside>
        </div>
    }.into_any()
}
