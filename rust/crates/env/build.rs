//! Exposes the npm package version as `PI_ENV_VERSION`, so `hello` reports the release the daemon shipped with.

fn main() {
    let manifest = "../../../packages/env/package.json";
    println!("cargo:rerun-if-changed={manifest}");
    let package = std::fs::read_to_string(manifest).expect("read packages/env/package.json");
    let version = package
        .split("\"version\"")
        .nth(1)
        .and_then(|rest| rest.split('"').nth(1))
        .expect("version in packages/env/package.json");
    println!("cargo:rustc-env=PI_ENV_VERSION={version}");
}
