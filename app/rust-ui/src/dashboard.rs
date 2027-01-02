use crate::icons::icon;
use leptos::prelude::*;
use serde::Deserialize;
use std::{cmp::Reverse, collections::HashMap, sync::Arc};

#[derive(Deserialize)]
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
    #[serde(default)]
    paused: bool,
    #[serde(default)]
    position: u32,
}

impl Resume {
    fn progress(&self) -> String {
        let mut label = format!("{} of {} answered", self.answered, self.total);
        if (1..=self.total).contains(&self.position) {
            label.push_str(&format!(" · Q{}", self.position));
        }
        label
    }
}

#[derive(Clone, Deserialize)]
pub struct Dashboard {
    #[serde(default)]
    student: bool,
    #[serde(deserialize_with = "read_courses")]
    courses: Arc<[IndexedCourse]>,
    favorite: String,
    practice_size: u32,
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
    if c.code.starts_with("GCP-") {
        "Google Cloud"
    } else if c.code.starts_with("K8S-")
        || matches!(c.code.as_str(), "CKA" | "CKS" | "KCNA" | "KCSA" | "CKAD")
    {
        "Kubernetes"
    } else if c.code.starts_with("CC") && c.title.contains("Claude") {
        "Claude"
    } else if c.title.contains("AWS")
        || matches!(
            c.code.split('-').next().unwrap_or_default(),
            "AIB"
                | "AIP"
                | "CLF"
                | "SAA"
                | "SAP"
                | "AIF"
                | "DEA"
                | "DOP"
                | "DVA"
                | "MLA"
                | "SCS"
                | "SOA"
        )
    {
        "AWS"
    } else {
        "Other"
    }
}

// The library is immutable until the next dashboard snapshot. Classify each
// course once, and keep sorting independent from the live text search.
struct IndexedCourse {
    course: Course,
    group: &'static str,
    search: String,
}

// Leptos clones the view model when a signal is read. Share the immutable
// search index between the model and its views instead of copying each title,
// code and instructor. Replacing the dashboard releases the previous index.
fn read_courses<'de, D: serde::Deserializer<'de>>(
    input: D,
) -> Result<Arc<[IndexedCourse]>, D::Error> {
    let courses = Vec::<Course>::deserialize(input)?;
    Ok(courses.into_iter().map(IndexedCourse::new).collect())
}

impl IndexedCourse {
    fn new(course: Course) -> Self {
        let group = track(&course);
        let search =
            format!("{} {} {}", course.title, course.code, course.instructor).to_lowercase();
        Self {
            course,
            group,
            search,
        }
    }
}

// Owned by the signed-in shell. Filters survive route changes, never logout
// or a new tab. Store the first result index so rotation won't lose its page.
#[derive(Clone, Copy)]
pub(crate) struct LibraryState {
    query: RwSignal<String>,
    order: RwSignal<String>,
    category: RwSignal<&'static str>,
    offset: RwSignal<usize>,
}

impl LibraryState {
    pub(crate) fn new() -> Self {
        Self {
            query: RwSignal::new(String::new()),
            order: RwSignal::new("default".to_owned()),
            category: RwSignal::new("All"),
            offset: RwSignal::new(0),
        }
    }
}

fn page_size() -> usize {
    if window()
        .inner_width()
        .ok()
        .and_then(|v| v.as_f64())
        .unwrap_or(0.)
        <= 1020.
    {
        6
    } else {
        12
    }
}

fn result_page(offset: usize, matches: usize, size: usize) -> usize {
    offset.min(matches.saturating_sub(1)) / size
}

fn totals(index: &[IndexedCourse], ids: &[usize]) -> (usize, u64) {
    (
        ids.len(),
        ids.iter().map(|&i| u64::from(index[i].course.count)).sum(),
    )
}

fn ordered_ids(index: &[IndexedCourse], order: &str) -> Vec<usize> {
    let mut ids: Vec<_> = (0..index.len()).collect();
    match order {
        "started" => ids.retain(|&i| index[i].course.last > 0),
        "new" => ids.retain(|&i| index[i].course.last == 0),
        _ => {}
    }
    // Stable sorts retain the catalog order for duplicate names and dates.
    match order {
        "name" => ids.sort_by_cached_key(|&i| index[i].course.title.to_lowercase()),
        "recent" | "started" => ids.sort_by_key(|&i| Reverse(index[i].course.last)),
        _ => {}
    }
    ids
}

fn matching_ids(index: &[IndexedCourse], ids: &[usize], group: &str, query: &str) -> Vec<usize> {
    let words: Vec<_> = query.split_whitespace().collect();
    if group == "All" && words.is_empty() {
        return ids.to_vec();
    }
    ids.iter()
        .copied()
        .filter(|&i| {
            let entry = &index[i];
            (group == "All" || entry.group == group)
                && words.iter().all(|&word| entry.search.contains(word))
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cloned_dashboard_reuses_the_index_across_views() {
        let model: Dashboard = serde_json::from_str(
            r#"{
            "courses":[{"id":"c1","code":"CKA","title":"Practice","instructor":"Ana",
            "count":20,"tests":1,"seen":0,"last":0}],"favorite":"c1","practice_size":10,
            "resume":null,"completed":0,"correct":0,"answered":0
        }"#,
        )
        .unwrap();
        let view = model.clone();
        assert!(Arc::ptr_eq(&model.courses, &view.courses));
        assert_eq!(matching_ids(&view.courses, &[0], "All", "ana"), [0]);
    }

    #[test]
    fn resume_progress_accepts_legacy_and_paused_sessions() {
        let mut a: Resume = serde_json::from_str(
            r#"{"id":"x","title":"Mock","code":"KCNA","answered":3,"total":64}"#,
        )
        .unwrap();
        assert!(!a.paused);
        assert_eq!(a.progress(), "3 of 64 answered");
        a.paused = true;
        a.position = 4;
        assert_eq!(a.progress(), "3 of 64 answered · Q4");
        a.position = 65;
        assert_eq!(a.progress(), "3 of 64 answered");
    }

    #[test]
    fn quick_options_distinguish_matching_codes_and_respect_the_available_count() {
        let row = |title: &str, count| {
            IndexedCourse::new(Course {
                id: title.into(),
                code: "CKA".into(),
                title: title.into(),
                instructor: "Ana".into(),
                count,
                tests: 1,
                seen: 0,
                last: 0,
                latest: None,
            })
        };
        let rows = [row("Exam", 36), row("Lab", 2), row("Empty", 0)];
        let options = quick_options(&rows, 5);
        assert_eq!(options[0].1, "CKA · Ana · Exam");
        assert_eq!(options[1].1, "CKA · Ana · Lab");
        assert_eq!(options.iter().map(|c| c.2).collect::<Vec<_>>(), [5, 2, 0]);
    }

    #[test]
    fn searching_preserves_original_ids_and_stable_sort_order() {
        let row = |code: &str, title: &str, last| {
            IndexedCourse::new(Course {
                id: code.into(),
                code: code.into(),
                title: title.into(),
                instructor: "Ana Gómez".into(),
                count: 1,
                tests: 1,
                seen: 0,
                last,
                latest: None,
            })
        };
        let rows = [
            row("SAA-C03", "Systems", 10),
            row("CKA", "Admin", 0),
            row("SAP-C02", "SYSTEMS", 20),
            row("DVA-C02", "Applications", 20),
        ];
        assert_eq!(ordered_ids(&rows, "name"), [1, 3, 0, 2]);
        assert_eq!(ordered_ids(&rows, "started"), [2, 3, 0]);
        assert_eq!(ordered_ids(&rows, "new"), [1]);
        let recent = ordered_ids(&rows, "recent");
        assert_eq!(matching_ids(&rows, &recent, "All", ""), [2, 3, 0, 1]);
        assert_eq!(
            matching_ids(&rows, &recent, "AWS", "gómez  sa system"),
            [2, 0]
        );
        assert!(matching_ids(&rows, &recent, "Kubernetes", "system").is_empty());
        assert_eq!(
            totals(&rows, &matching_ids(&rows, &recent, "AWS", "system")),
            (2, 2)
        );
        assert_eq!(totals(&rows, &[]), (0, 0));
    }

    #[test]
    fn resized_and_reduced_lists_keep_the_anchor_on_a_valid_page() {
        assert_eq!(result_page(18, 30, 6), 3);
        assert_eq!(result_page(18, 30, 12), 1);
        assert_eq!(result_page(18, 12, 6), 1);
        assert_eq!(result_page(18, 0, 12), 0);
    }
}

fn card(entry: &IndexedCourse) -> impl IntoView + use<> {
    let c = &entry.course;
    let (class, word) = match entry.group {
        "Google Cloud" => ("gcloud", "GCP"),
        "Kubernetes" => ("kube", "K8s"),
        "Claude" => ("claude", "✳"),
        "AWS" => ("aws", "AWS"),
        _ => ("custom", ""),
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
        c.instructor.clone()
    };
    let pc = percent(c.seen.into(), c.count.into());
    let (label, width) = if c.seen > 0 && pc == 0 {
        ("<1%".to_owned(), 1)
    } else {
        (format!("{pc}%"), pc)
    };
    let state = c
        .latest
        .map(|s| format!("Last score {s}%"))
        .or_else(|| (c.last > 0).then(|| "In progress".to_owned()));
    view! {
        <article class="course-line">
          <span class=format!("book-cover {class}") aria-hidden="true"><span>{word}{word.is_empty().then(||icon("book"))}</span></span>
          <div class="course-title">
            <div class="course-key">{c.code.clone()}{state.map(|s|view!{<span>{s}</span>})}</div>
            <h3><button type="button" class="course-name" data-id=c.id.clone() data-action="course" disabled=c.count==0>{title}</button></h3>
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
            <button type="button" data-id=c.id.clone() data-action="course-mock" disabled=c.count==0>{icon("mock")}"Mock exam"</button>
          </div>
        </article>
    }
}

fn quick_options(index: &[IndexedCourse], size: u32) -> Vec<(String, String, u32)> {
    let mut codes = HashMap::new();
    for row in index.iter().filter(|row| row.course.count > 0) {
        *codes.entry(&row.course.code).or_insert(0u32) += 1;
    }
    let mut labels = HashMap::new();
    let mut options: Vec<_> = index
        .iter()
        .map(|row| {
            let c = &row.course;
            let label = if c.count > 0 && codes[&c.code] > 1 && !c.instructor.is_empty() {
                format!(
                    "{} · {}",
                    c.code,
                    c.instructor.split(" and ").next().unwrap_or_default()
                )
            } else if c.count > 0 && codes[&c.code] > 1 {
                format!("{} · {}", c.code, c.title)
            } else {
                c.code.clone()
            };
            if c.count > 0 {
                *labels.entry(label.clone()).or_insert(0u32) += 1;
            }
            (c.id.clone(), label, c.count.min(size))
        })
        .collect();
    for (row, (_, label, count)) in index.iter().zip(&mut options) {
        if *count > 0 && labels[label] > 1 {
            label.push_str(" · ");
            label.push_str(&row.course.title);
        }
    }
    options
}

fn study_action(
    data: Dashboard,
    index: StoredValue<Arc<[IndexedCourse]>>,
    filtered: Memo<Vec<usize>>,
) -> impl IntoView {
    let body = if let Some(a) = data.resume {
        let progress = a.progress();
        view!{
            <div class="session-copy">
              <div class="session-kicker" class:paused=a.paused
                style:display=a.paused.then_some("block") style:margin-bottom=a.paused.then_some("3px")>
                {if a.paused {"Exam paused"} else {"Continue studying"}}
              </div>
              <h2>{if a.title.contains(&a.code) {a.title} else {format!("{} · {}",a.code,a.title)}}</h2>
              <p>{progress}</p>
              <div class="bar" role="progressbar" aria-label="Session progress"
                aria-valuenow=a.answered.to_string() aria-valuemax=a.total.to_string()>
                <i style:width=format!("{}%",percent(a.answered.into(),a.total.into()))></i>
              </div>
            </div>
            <div class="session-controls">

              <button class="btn primary" data-action="resume" aria-label="Resume session" data-id=a.id>"Resume "{icon("arrow")}</button>
            </div>
        }.into_any()
    } else if index.with_value(|rows| rows.iter().any(|row| row.course.count > 0)) {
        let practice_size = data.practice_size;
        let options = index.with_value(|rows| quick_options(rows, practice_size));
        let selected = RwSignal::new(data.favorite);
        // Rebuild only on a change of matching courses, never on pagination or a manual selection.
        let controls = move || {
            filtered.with(|ids| {
            let mut ready = ids.iter().map(|&i| &options[i]).filter(|(_,_,count)| *count > 0);
            let Some(first) = ready.clone().next() else {
                return view! {<p class="muted">"No practice questions match these filters."</p>}.into_any();
            };
            let default = selected.with_untracked(|id| ready.clone().find(|item|item.0==*id)).unwrap_or(first);
            let warm_count = RwSignal::new(default.2);
            let choices = ready.by_ref().map(|(id,label,_)| {
                view! {<option value=id.clone() selected=*id==default.0>{label.clone()}</option>}
            }).collect_view();
            view!{
              <div class="session-copy">
                <h2>"Quick practice"</h2>
                <p>{move ||format!("{} random {} with instant feedback",warm_count.get(),if warm_count.get()==1{"question"}else{"questions"})}</p>
              </div>
              <div class="session-controls">
                <select aria-label="Quick practice course" id="quick" on:change=move |ev|{
                    let id = event_target_value(&ev);
                    // A selection is infrequent. Reuse the index rather than
                    // retaining a second map of every course ID and count.
                    let count = index.with_value(|rows| rows.iter()
                        .find(|row| row.course.id == id)
                        .map(|row| row.course.count.min(practice_size)));
                    if let Some(count) = count {
                        warm_count.set(count);
                        selected.set(id);
                    }
                }>{choices}</select>
                <button class="btn primary" data-action="warm">"Start practice "{icon("arrow")}</button>
              </div>
            }.into_any()
        })
        };
        view! { {controls} }.into_any()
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
fn pager(
    offset: RwSignal<usize>,
    size: RwSignal<usize>,
    page: Memo<usize>,
    pages: Memo<usize>,
    bottom: bool,
) -> impl IntoView {
    let change = move |next: usize| {
        offset.set(next.min(pages.get_untracked().saturating_sub(1)) * size.get_untracked());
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
    let in_progress = data.resume.is_some();
    let expanded = RwSignal::new(false);
    let mut data = data;
    let completed = data.completed.to_string();
    let accuracy = if data.answered == 0 {
        "—".to_owned()
    } else {
        format!("{}%", percent(data.correct, data.answered))
    };
    let count = data.courses.len();
    let LibraryState {
        query,
        order,
        category,
        offset,
    } = expect_context::<LibraryState>();
    let selected = order.get_untracked();
    let size = RwSignal::new(page_size());
    let resize = window_event_listener_untyped("resize", move |_| {
        let next = page_size();
        if next != size.get_untracked() {
            size.set(next);
        }
    });
    on_cleanup(move || resize.remove());
    let index = std::mem::take(&mut data.courses);
    let saved = category.get_untracked();
    if saved != "All" && !index.iter().any(|c| c.group == saved) {
        category.set("All");
        offset.set(0);
    }
    let tracks = [
        "All",
        "AWS",
        "Google Cloud",
        "Kubernetes",
        "Claude",
        "Other",
    ];
    let tabs = tracks.into_iter().filter_map(|group| {
        let n = if group=="All" { count } else { index.iter().filter(|c|c.group==group).count() };
        let short = match group { "Google Cloud" => "GCP", "Kubernetes" => "K8s", _ => group };
        (n>0).then(||view! {
          <button type="button" title=group aria-label=format!("{group} ({n})") aria-pressed=move||if category.get()==group {"true"} else {"false"} on:click=move|_|{offset.set(0);category.set(group)}>
            <span class="track-full">{group}</span><span class="track-short">{short}</span><span class="track-total">{n}</span>
          </button>
        })
    }).collect_view();
    let index = StoredValue::new(index);
    let ordered =
        Memo::new(move |_| index.with_value(|rows| order.with(|sort| ordered_ids(rows, sort))));
    let filtered = Memo::new(move |_| {
        index.with_value(|rows| {
            let tab = category.get();
            ordered
                .with(|ids| query.with(|term| matching_ids(rows, ids, tab, &term.to_lowercase())))
        })
    });
    let action = study_action(data, index, filtered);
    let stats = Memo::new(move |_| filtered.with(|ids| index.with_value(|rows| totals(rows, ids))));
    let pages = Memo::new(move |_| stats.get().0.div_ceil(size.get()));
    let page = Memo::new(move |_| result_page(offset.get(), stats.get().0, size.get()));
    // Changes to other pages should not rebuild the visible cards.
    let visible = Memo::new(move |_| {
        filtered.with(|ids| {
            let size = size.get();
            let start = (page.get() * size).min(ids.len());
            ids[start..(start + size).min(ids.len())].to_vec()
        })
    });
    let cards = move || {
        visible.with(|ids| {
        if ids.is_empty() {
            return view! {<p class="muted">"No matches. Change the filters or try an exam code or instructor name."</p>}
                .into_any();
        }
        index.with_value(|rows| ids.iter().map(|&i| card(&rows[i])).collect_view().into_any())
    })
    };
    view!{
        <div class="library-layout">
          <div class="library-main">
            <div class="library-tools" id="library">
              <div class="library-size" role="status" aria-atomic="true">{move || {
                  let (count, total) = stats.get();
                  view!{ {count}{if count==1{" course"}else{" courses"}}<span>" · "{grouped(total)}{if total==1{" question"}else{" questions"}}</span> }
              }}</div>
              {pager(offset,size,page,pages,false)}
              <div class="filters">
            <label class="search">{icon("search")}<input type="search" placeholder="Search courses" aria-label="Search courses"
              prop:value=query.get_untracked() on:input=move |ev|{offset.set(0);query.set(event_target_value(&ev))}/></label>
            <label class="course-sort">
            <svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M4 7h16M7 12h10M10 17h4"/>
            </svg>
            <select id="sort" aria-label="Sort courses" on:change=move |ev|{offset.set(0);order.set(event_target_value(&ev))}>
              <option value="default" selected=selected=="default">"Sort"</option><option value="name" selected=selected=="name">"Name A–Z"</option><option value="recent" selected=selected=="recent">"Recent"</option>
              <option value="started" selected=selected=="started">"Started"</option><option value="new" selected=selected=="new">"Not started"</option>
            </select></label>
        </div></div>
        <div class="course-tabs" role="group" aria-label="Filter courses by certification">{tabs}</div>
        <div id="cards" class="course-list">{cards}</div>
        {pager(offset,size,page,pages,true)}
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
                  {stat("check","Completed",completed)}
                  {stat("target","Accuracy",accuracy)}
                </div>
              </div>
            </div>
          </aside>
        </div>
    }.into_any()
}
