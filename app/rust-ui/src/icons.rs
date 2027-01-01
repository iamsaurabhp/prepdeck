use leptos::prelude::*;

pub fn icon(name: &str) -> impl IntoView {
    let path = match name {
        "home" => "M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z",
        "book" => "M12 6q-5-4-10-1v14q6-3 10 1 4-4 10-1V5q-5-3-10 1v14",
        "target" => "M21 12a9 9 0 1 1-9-9 M17 12a5 5 0 1 1-5-5 M12 12l9-9M17 3v4h4",
        "mock" => "M9 5H5v16h14V5h-4M9 3h6v4H9z M9 12h6 M9 16h4",
        "history" => "M3 11a9 9 0 1 1 2.4 7 M3 5v6h6 M12 7v6l3 2",
        "bookmark" => "M6 3h12a1 1 0 0 1 1 1v17l-7-5-7 5V4a1 1 0 0 1 1-1Z",
        "chart" => "M4 4v16h16M8 15v-4m5 4V6m5 9V9",
        "manage" => "M3 7l9-4 9 4-9 4-9-4ZM3 12l9 4 9-4 M3 17l9 4 9-4",
        "students" => "M15 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2M12.5 7a4 4 0 1 1-8 0 4 4 0 1 1 8 0M22 21v-2a4 4 0 0 0-3-4M16 3.2a4 4 0 0 1 0 7.6",
        "settings" => {
            "M3 6h4m4 0h10M3 12h11m4 0h3M3 18h6m4 0h8 M7 4h4v4H7zM14 10h4v4h-4zM9 16h4v4H9z"
        }
        "arrow" => "M4 12h16M14 6l6 6-6 6",
        "chevron" => "M9 6l6 6-6 6",
        "check" => "m5 12 5 5L20 6",
        "search" => "M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0m-2 5 6 6",
        "menu" => "M4 6h16M4 12h16M4 18h16",
        "spark" => "m13 2-9 12h7l-1 8 10-12h-8z",
        "cal" => "M4 5h16v16H4zM4 10h16M8 3v4m8-4v4M8 14h1m4 0h1m-6 3h1",
        _ => "",
    };
    view! {<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d=path/></svg>}
}
