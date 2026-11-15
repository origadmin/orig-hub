//! 局域网共享的 Windows 入站放行（BUG-1023）。
//!
//! 为什么必须自动做：共享的只读 listener 绑在**用户选定的网卡 IP** 上，一旦
//! Windows 防火墙对该端口没有入站放行规则，别的设备连 TCP 都握不上手，浏览器
//! 只会显示「无法访问此网站」——用户无法从界面区分「服务没开」还是「防火墙挡了」。
//!
//! 判据顺序（每步只做必要的动作，绝不无谓弹 UAC）：
//!  1. 三个 profile 全关 ⇒ `not_needed`，不加规则（加了也不生效，纯噪音）。
//!  2. 已有同名规则 ⇒ `allowed`。
//!  3. 已提权 ⇒ 直接 `netsh add`。
//!  4. 未提权 ⇒ `Start-Process -Verb RunAs` 提权执行（用户看到一次 UAC）；
//!     拒绝/超时 ⇒ `denied`，**不假装放行**，由界面引导重试。
//!
//! 读开关走注册表 `EnableFirewall`（REG_DWORD 0x0/0x1）：`netsh` 的文本输出随系统
//! 语言变化（中文机是「启用/关闭」，还被代码页弄成乱码），注册表值 locale 无关。

use serde::Serialize;

/// 四种真实结局 + 「本机不需要」。任何「不知道」都不许伪装成 allowed。
pub const NOT_NEEDED: &str = "not_needed";
pub const ALLOWED: &str = "allowed";
pub const DENIED: &str = "denied";
pub const FAILED: &str = "failed";
/// 非 Windows 平台（界面按「本机无需放行」展示，不隐藏该字段）。
#[allow(dead_code)]
pub const UNSUPPORTED: &str = "unsupported";

#[derive(Debug, Clone, Serialize)]
pub struct FirewallStatus {
    /// `not_needed` / `allowed` / `denied` / `failed` / `unsupported`
    pub state: &'static str,
    /// 规则名（要与 Windows 防火墙列表里那一行对得上，便于排查）
    pub rule: String,
    pub port: u16,
    /// 提权被拒/命令失败的原始原因；成功时 None。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
}

pub fn rule_name(port: u16) -> String {
    format!("OrigHub Share {port}")
}

/// 纯决策：给定「防火墙是否开着」与「规则是否在」，该报哪个状态。
///
/// 抽成纯函数是为了让分支可被单测钉死（`firewall_enabled()` 读的是真机注册表，
/// 而测试不该改写用户的系统设置）。判据只有一条铁律：**没规则就绝不能报 allowed**。
pub fn decide(enabled: Option<bool>, rule_present: bool) -> &'static str {
    if matches!(enabled, Some(false)) {
        // 防火墙全关：加规则也不生效，如实说「不需要」，不制造假动作。
        return NOT_NEEDED;
    }
    if rule_present {
        ALLOWED
    } else {
        DENIED
    }
}

#[cfg(not(windows))]
mod imp {
    use super::*;

    pub fn ensure_inbound(port: u16) -> FirewallStatus {
        FirewallStatus {
            state: UNSUPPORTED,
            rule: rule_name(port),
            port,
            detail: Some("only implemented on Windows".into()),
        }
    }

    pub fn probe(port: u16) -> FirewallStatus {
        ensure_inbound(port)
    }
}

#[cfg(windows)]
mod imp {
    use super::*;
    use std::os::windows::process::CommandExt;
    use std::process::{Command, Stdio};
    use std::time::{Duration, Instant};

    /// UAC 要人点，给足 3 分钟；超时按 denied 处理。
    const ELEVATE_TIMEOUT: Duration = Duration::from_secs(180);
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;

    fn cmd(program: &str) -> Command {
        let mut c = Command::new(program);
        c.creation_flags(CREATE_NO_WINDOW);
        c
    }

    /// 三个 profile 的 `EnableFirewall` 全为 0 ⇒ 防火墙没在工作。
    /// None = 读不出来（此时按「可能开着」处理，宁可多一条规则）。
    fn firewall_enabled() -> Option<bool> {
        let mut saw_any = false;
        let mut any_on = false;
        for profile in ["DomainProfile", "StandardProfile", "PublicProfile"] {
            let key = format!(
                r"HKLM\SYSTEM\CurrentControlSet\Services\SharedAccess\Parameters\FirewallPolicy\{profile}"
            );
            let Ok(out) = cmd("reg")
                .args(["query", &key, "/v", "EnableFirewall"])
                .stdout(Stdio::piped())
                .stderr(Stdio::null())
                .output()
            else {
                continue;
            };
            let text = String::from_utf8_lossy(&out.stdout);
            let Some(line) = text.lines().find(|l| l.contains("EnableFirewall")) else {
                continue;
            };
            // 形如 `    EnableFirewall    REG_DWORD    0x1`
            let Some(raw) = line.split("REG_DWORD").nth(1) else {
                continue;
            };
            saw_any = true;
            any_on |= raw.trim().ends_with('1');
        }
        if saw_any { Some(any_on) } else { None }
    }

    fn rule_exists(name: &str) -> bool {
        cmd("netsh")
            .args(["advfirewall", "firewall", "show", "rule", &format!("name={name}")])
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .map(|s| s.success())
            .unwrap_or(false)
    }

    fn add_rule_direct(name: &str, port: u16) -> Result<(), String> {
        let out = cmd("netsh")
            .args([
                "advfirewall",
                "firewall",
                "add",
                "rule",
                &format!("name={name}"),
                "dir=in",
                "action=allow",
                "protocol=TCP",
                &format!("localport={port}"),
                "profile=any",
            ])
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .output()
            .map_err(|e| format!("spawn netsh failed: {e}"))?;
        if out.status.success() {
            return Ok(());
        }
        let msg = String::from_utf8_lossy(&out.stdout).trim().to_string();
        let err = String::from_utf8_lossy(&out.stderr).trim().to_string();
        Err(if err.is_empty() { msg } else { err })
    }

    /// 提权执行一条 netsh add。用户点「否」⇒ PowerShell 抛错 ⇒ 这里返 Err。
    fn add_rule_elevated(name: &str, port: u16) -> Result<(), String> {
        let netsh_args = format!(
            "advfirewall firewall add rule name=\"{name}\" dir=in action=allow protocol=TCP localport={port} profile=any"
        );
        let ps = format!(
            "$p = Start-Process -FilePath netsh.exe -ArgumentList '{}' -Verb RunAs -Wait -PassThru; exit $p.ExitCode",
            netsh_args
        );
        let mut child = cmd("powershell")
            .args(["-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-Command", &ps])
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(|e| format!("spawn powershell failed: {e}"))?;

        let started = Instant::now();
        loop {
            match child.try_wait() {
                Ok(Some(status)) => {
                    if status.success() {
                        return Ok(());
                    }
                    let mut buf = String::new();
                    if let Some(mut err) = child.stderr.take() {
                        use std::io::Read;
                        let _ = err.read_to_string(&mut buf);
                    }
                    let msg = buf.trim().to_string();
                    return Err(if msg.is_empty() {
                        "elevation cancelled or netsh failed".to_string()
                    } else {
                        msg
                    });
                }
                Ok(None) => {
                    if started.elapsed() > ELEVATE_TIMEOUT {
                        let _ = child.kill();
                        return Err("elevation timed out (UAC not confirmed)".to_string());
                    }
                    std::thread::sleep(Duration::from_millis(200));
                }
                Err(e) => return Err(format!("wait powershell failed: {e}")),
            }
        }
    }

    /// 只读探测：本机需不需要放行、已经放行了没有。绝不触发 UAC。
    pub fn probe(port: u16) -> FirewallStatus {
        let rule = rule_name(port);
        let enabled = firewall_enabled();
        let present = rule_exists(&rule);
        let state = decide(enabled, present);
        FirewallStatus {
            state,
            rule,
            port,
            detail: if state == DENIED {
                Some("no inbound rule for this port yet".into())
            } else {
                None
            },
        }
    }

    /// 真正放行（可能弹一次 UAC）。
    pub fn ensure_inbound(port: u16) -> FirewallStatus {
        let rule = rule_name(port);
        let enabled = firewall_enabled();
        if matches!(enabled, Some(false)) {
            return FirewallStatus {
                state: NOT_NEEDED,
                rule,
                port,
                detail: None,
            };
        }
        if rule_exists(&rule) {
            return FirewallStatus {
                state: ALLOWED,
                rule,
                port,
                detail: None,
            };
        }
        if let Err(e) = add_rule_direct(&rule, port) {
            // 绝大多数情况是「需要提权」；提权也失败时把两段原因都留下。
            if let Err(e2) = add_rule_elevated(&rule, port) {
                return FirewallStatus {
                    state: DENIED,
                    rule,
                    port,
                    detail: Some(format!("direct: {e}; elevated: {e2}")),
                };
            }
        }
        // 只有规则真的存在才算 allowed —— 命令成功但规则没落地同样不许假绿。
        if rule_exists(&rule) {
            FirewallStatus {
                state: ALLOWED,
                rule,
                port,
                detail: None,
            }
        } else {
            FirewallStatus {
                state: FAILED,
                rule,
                port,
                detail: Some("rule still missing after add".into()),
            }
        }
    }
}

pub use imp::{ensure_inbound, probe};

#[cfg(test)]
mod tests {
    use super::*;

    /// 分支真值表：没规则绝不可能是 allowed；防火墙全关时不制造「已放行」的假读数。
    #[test]
    fn decision_table_never_fakes_allowed() {
        assert_eq!(decide(Some(false), false), NOT_NEEDED);
        assert_eq!(decide(Some(false), true), NOT_NEEDED);
        assert_eq!(decide(Some(true), true), ALLOWED);
        assert_eq!(decide(Some(true), false), DENIED);
        // 读不出开关时按「可能需要放行」处理：有规则才 allowed。
        assert_eq!(decide(None, true), ALLOWED);
        assert_eq!(decide(None, false), DENIED);
    }

    #[test]
    fn rule_name_is_stable_and_port_scoped() {
        assert_eq!(rule_name(18088), "OrigHub Share 18088");
        assert_ne!(rule_name(18088), rule_name(18089));
    }
}
