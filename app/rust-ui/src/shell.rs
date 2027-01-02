use crate::dashboard::{Dashboard, Overview};
use crate::icons::icon;
use leptos::{mount::mount_to, prelude::*};
use std::cell::Cell;
use wasm_bindgen::{JsCast, prelude::*};

#[derive(Clone, Copy)]
struct Shell {
    page: RwSignal<String>,
    dashboard: RwSignal<Option<Dashboard>>,
}
thread_local! {
    static APP: Cell<Option<Shell>>=const { Cell::new(None) };
}

const NAV: [(&str, &str, &str); 9] = [
    ("home", "Library", "book"),
    ("practice", "Practice", "target"),
    ("mock", "Mock exams", "mock"),
    ("bookmark", "Bookmarks", "bookmark"),
    ("history", "History", "history"),
    ("chart", "Analytics", "chart"),
    ("manage", "Course manager", "manage"),
    ("students", "Users", "students"),
    ("settings", "Settings", "settings"),
];

fn heading(page: &str) -> &'static str {
    match page {
        "home" => "Course library",
        "result" => "Session results",
        _ => NAV
            .iter()
            .find(|n| n.0 == page)
            .map(|n| n.1)
            .unwrap_or("Study session"),
    }
}

#[component]
fn App(login: String, local: bool, date: String, role: String, edit: bool, directory: bool) -> impl IntoView {
    let page = RwSignal::new("home".to_owned());
    let dashboard = RwSignal::<Option<Dashboard>>::new(None);
    provide_context(crate::dashboard::LibraryState::new());
    APP.set(Some(Shell { page, dashboard }));
    let initial = login.chars().take(1).collect::<String>().to_uppercase();
    let nav=NAV.into_iter().filter(|(id,_,_)| match *id {
        "students" => directory && !local,
        "manage" => edit,
        _ => true,
    }).map(|(id,label,symbol)| {
        let group=match id{"home"=>Some("Study"),"manage"=>Some("Administration"),"students" if !edit=>Some("Administration"),_=>None};
        view!{
            {group.map(|n|view!{<div class="nav-label">{n}</div>})}
            <button type="button" class="nav-link" data-action=id
              aria-current=move ||page.with(|p|(p==id).then_some("page"))>
              {icon(symbol)}{label}{(id=="bookmark").then(||view!{<span id="countSaved"></span>})}
            </button>
        }
    }).collect_view();
    let shortcuts = [
        ("home", "Library", "book"), ("practice", "Practice", "target"), ("mock", "Mock", "mock"),
        ("history", "History", "history"), ("menu", "More", "menu"),
    ].into_iter().map(|(id,label,glyph)| view!{
        <button type="button" data-action=id aria-current=move ||page.with(|p|(p==id).then_some("page"))>
          {icon(glyph)}<span>{label}</span>
        </button>
    }).collect_view();
    view! {
        <button type="button" class="skip-content" data-action="skip">"Skip to content"</button>
        <div id="scrim" data-action="menu" aria-hidden="true"></div>
        <aside id="rail">
          <div class="rail-head">
            <button type="button" class="brand" data-action="home"><img src="./mark.svg" width="36" height="36" alt=""/>"Prepdeck"</button>
            <button type="button" class="rail-close" data-action="menu" aria-label="Close menu"><span aria-hidden="true">"×"</span></button>
          </div>
          <nav aria-label="Main navigation">{nav}</nav>
          <div class="rail-tail"><div class="profile">
            <span class="avatar">{initial}</span><span><b>{login}</b><small>{if local{"Local profile".to_owned()}else{role}}</small></span>
          </div></div>
        </aside>
        <main tabindex="-1"><div class="container">
          <div class="mobile"><button aria-label="Menu" class="iconBtn" data-action="menu">{icon("menu")}</button><b><img src="./mark.svg" width="27" height="27" alt=""/>"Prepdeck"</b></div>
          <header><h1>{move||page.with(|p|heading(p))}</h1>
            <div class="head-meta"><span id="sync" role="status" aria-atomic="true"></span><span class="date">{icon("cal")}{date}</span></div>
          </header>
          <section id="overview" class="stack view" hidden=move ||page.with(|p|p!="home")>
            {move||dashboard.get().map(|data|view!{<Overview data=data/>})}
          </section>
          <section id="content" hidden=move ||page.with(|p|p=="home")></section>
        </div></main>
        <nav class="study-dock" aria-label="Study shortcuts">{shortcuts}</nav>
    }
}

#[wasm_bindgen]
pub fn mount_app(login: String, local: bool, date: String, role: String, edit: bool, directory: bool) -> Result<(), JsValue> {
    let root = document()
        .get_element_by_id("root")
        .ok_or_else(|| JsValue::from_str("Missing application root"))?
        .unchecked_into::<web_sys::HtmlElement>();
    root.set_inner_html("");
    mount_to(
        root,
        move || view! {<App login=login local=local date=date role=role edit=edit directory=directory/>},
    )
    .forget();
    Ok(())
}

#[wasm_bindgen]
pub fn set_page(page: &str, model: Option<String>) -> Result<(), JsValue> {
    let shell = APP
        .get()
        .ok_or_else(|| JsValue::from_str("Start the application first"))?;
    let data = model
        .as_deref()
        .map(serde_json::from_str::<Dashboard>)
        .transpose()
        .map_err(|_| JsValue::from_str("Unable to read the course list."))?;
    document().set_title(&format!("{} · Prepdeck", heading(page)));
    shell.dashboard.set(data);
    shell.page.set(page.to_owned());
    Ok(())
}
