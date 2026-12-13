//! Desktop executable entry point. Application setup lives in the library crate.

// Release builds run as a Windows GUI application without a console window.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    quotoai_lib::run()
}
