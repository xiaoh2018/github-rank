# Port rules

Behavior the port must keep exactly, learned from corrections. Every agent prompt rust-anything writes includes these rules. Edit them by hand, or add one with `rust-anything rules --add`.

- md 渲染的 wasm 端口（rust/js-rs）不要 enable：bench 显示比 V8 慢 3~4 倍（160KB 文档 5.2ms vs 20.8ms），保留它只作行为基线（record 125 例 + gate）。
