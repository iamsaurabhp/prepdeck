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
        "Google Cloud" => ("gcloud","G"),
        "Kubernetes" => ("kube","☸"),
        "Claude" => ("claude","✳"),
        "AWS" => ("aws","aws"),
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
    view! {
        <article class="course">
          <div class="row">
            <span class=format!("badge {class}") aria-hidden="true">{word}{word.is_empty().then(||icon("book"))}</span>
            <span class="code">{c.code}</span>
            <button class="iconBtn open-course" aria-label=format!("Open {}",c.title) data-id=c.id.clone() data-action="course">{icon("chevron")}</button>
          </div>
          <div><h3>{title}</h3><div class="byline">{byline}</div></div>
          <div class="course-meta">{c.tests}{if c.tests==1 {" test "}else{" tests "}}<span>"·"</span>
            {grouped(c.count.into())}{if c.count==1 {" question"}else{" questions"}}<b>{label}</b></div>
          <div class="bar" role="progressbar" aria-label="Questions covered" aria-valuenow=pc.to_string() aria-valuemax="100"><i style:width=format!("{width}%")></i></div>
          <div class="course-foot"><small>{if let Some(score)=c.latest {format!("Last score {score}%")} else if c.last>0 {"In progress".to_owned()} else {"Not started".to_owned()}}</small>
            <button type="button" class="course-exam" data-id=c.id data-action="course-mock" disabled=c.count==0>{icon("mock")}"Mock exam"</button>
          </div>
        </article>
    }
}

fn hero(data: &Dashboard) -> impl IntoView + use<> {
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
            <div class="eyebrow">{icon("history")}"In progress"</div>
            <h2>{a.title}</h2>
            <p>{format!("{} · {} of {} answered",a.code,a.answered,a.total)}</p>
            <div class="actions">
              <button class="btn white" data-action="resume" data-id=a.id>"Resume session "{icon("arrow")}</button>
              <button class="btn glass" data-action="history">"View history"</button>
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
            <div class="eyebrow">{icon("spark")}"Quick practice"</div>
            <h2>"Ready for a warm-up?"</h2>
            <p>{move ||format!("Try {} random {} with instant feedback.",warm_count.get(),if warm_count.get()==1{"question"}else{"questions"})}</p>
            <div class="actions">
              <select aria-label="Quick practice course" id="quick" on:change=move |ev|{
                 if let Some(size)=sizes.get(&event_target_value(&ev)){warm_count.set(*size)}
              }>{options}</select>
              <button class="btn white" data-action="warm">"Start practice "{icon("arrow")}</button>
            </div>
        }.into_any()
    } else if data.student {
        view! {<h2>"Waiting for questions"</h2><p>"Your courses have no available questions yet."</p>}.into_any()
    } else {
        view! {<h2>"Ready for a warm-up?"</h2><p>"Create your first test to start practicing."</p>
        <button class="btn white" data-action="manage">"Manage courses"</button>}
        .into_any()
    };
    view! {<div class="hero"><div class="hero-body">{body}</div><img src="./hero.svg" alt=""/></div>}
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
    let banner = hero(&data);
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
    let tracks = ["All","AWS","Google Cloud","Kubernetes","Claude","Other"];
    let tabs = tracks.into_iter().filter_map(|group| {
        let n = if group=="All" { count } else { data.courses.iter().filter(|c|track(c)==group).count() };
        (n>0).then(||view! {
          <button type="button" aria-pressed=move||if category.get()==group {"true"} else {"false"} on:click=move|_|category.set(group)>
            {group}<span>{n}</span>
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
    let cards = move || {
        let term = query.get();
        let tab = category.get();
        let mut matches: Vec<_> = index
            .iter()
            .filter(|(key, c)| (tab=="All" || track(c)==tab) && term.split_whitespace().all(|word|key.contains(word)))
            .map(|(_, c)| c)
            .collect();
        match order.get().as_str() {
            "name" => matches.sort_by_cached_key(|c| c.title.to_lowercase()),
            "recent" => matches.sort_by_key(|c| Reverse(c.last)),
            "new" => matches.retain(|c|c.last==0),
            "started" => {matches.retain(|c|c.last>0); matches.sort_by_key(|c| Reverse(c.last));},
            _ => {}
        }
        if matches.is_empty() {
            return view! {<p class="muted">"No matches. Change the filters or try an exam code or instructor name."</p>}
                .into_any();
        }
        matches
            .into_iter()
            .cloned()
            .map(card)
            .collect_view()
            .into_any()
    };
    view!{
        {banner}
        <div class="stats dashboard-stats">
          {stat("manage","Courses",count.to_string())}
          {stat("book","Question entries",grouped(total))}
          {stat("check","Completed",data.completed.to_string())}
          {stat("target","Accuracy",accuracy)}
        </div>
        <div class="toolbar library"><h2>"My courses"</h2><div class="actions">
            <label class="search">{icon("search")}<input type="search" placeholder="Exam, course or instructor" aria-label="Search courses"
              on:input=move |ev|query.set(event_target_value(&ev).trim().to_lowercase())/></label>
            <select id="sort" aria-label="Sort courses" on:change=move |ev|order.set(event_target_value(&ev))>
              <option value="default">"Default order"</option><option value="name">"Name A–Z"</option><option value="recent">"Recently studied"</option>
              <option value="started">"Started only"</option><option value="new">"Not started"</option>
            </select>
        </div></div>
        <div class="tracks" role="group" aria-label="Filter courses by certification">{tabs}</div>
        <div id="cards" class="cards">{cards}</div>
    }.into_any()
}
