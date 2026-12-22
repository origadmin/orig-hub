//! 系统凭据存储（BUG-1390 / `hub-ee-third-party-oauth-2026-12-21.md` §1）。
//!
//! 设计档要求：OAuth 授权令牌入系统凭据存储（keychain / credential manager），
//! **不写 hub 配置、不进日志**。本模块只提供最小三操作（save / load / delete），
//! 令牌序列化与生命周期由 [`crate::oauth_client`] 负责。
//!
//! - Windows：`advapi32` 的 Credential Manager（generic credential，本机持久）。
//! - 非 Windows：`$XDG_CONFIG_HOME`（或 `$HOME/.config`）下 0600 文件兜底。

#[cfg(windows)]
mod imp {
    use std::ffi::c_void;

    type DWORD = u32;
    type BOOL = i32;
    type LPCWSTR = *const u16;
    type LPWSTR = *mut u16;

    #[repr(C)]
    struct FileTime {
        low: u32,
        high: u32,
    }

    #[repr(C)]
    struct CredentialW {
        flags: DWORD,
        type_: DWORD,
        target_name: LPWSTR,
        comment: LPWSTR,
        last_written: FileTime,
        credential_blob_size: DWORD,
        credential_blob: *mut u8,
        persist: DWORD,
        attribute_count: DWORD,
        attributes: *mut c_void,
        target_alias: LPWSTR,
        user_name: LPWSTR,
    }

    #[link(name = "advapi32")]
    extern "system" {
        fn CredWriteW(credential: *const CredentialW, flags: DWORD) -> BOOL;
        fn CredReadW(
            target_name: LPCWSTR,
            type_: DWORD,
            flags: DWORD,
            credential: *mut *mut CredentialW,
        ) -> BOOL;
        fn CredDeleteW(target_name: LPCWSTR, type_: DWORD, flags: DWORD) -> BOOL;
        fn CredFree(buffer: *mut c_void);
    }

    const CRED_TYPE_GENERIC: DWORD = 1;
    const CRED_PERSIST_LOCAL_MACHINE: DWORD = 2;
    const ERROR_NOT_FOUND: i32 = 1168;

    fn wide(s: &str) -> Vec<u16> {
        s.encode_utf16().chain(std::iter::once(0)).collect()
    }

    pub fn save(target: &str, secret: &str) -> Result<(), String> {
        let mut target_w = wide(target);
        let mut blob = secret.as_bytes().to_vec();
        let cred = CredentialW {
            flags: 0,
            type_: CRED_TYPE_GENERIC,
            target_name: target_w.as_mut_ptr(),
            comment: std::ptr::null_mut(),
            last_written: FileTime { low: 0, high: 0 },
            credential_blob_size: blob.len() as DWORD,
            credential_blob: blob.as_mut_ptr(),
            persist: CRED_PERSIST_LOCAL_MACHINE,
            attribute_count: 0,
            attributes: std::ptr::null_mut(),
            target_alias: std::ptr::null_mut(),
            user_name: std::ptr::null_mut(),
        };
        let ok = unsafe { CredWriteW(&cred, 0) };
        if ok == 0 {
            return Err(format!(
                "CredWriteW failed: {}",
                std::io::Error::last_os_error()
            ));
        }
        Ok(())
    }

    pub fn load(target: &str) -> Option<String> {
        let target_w = wide(target);
        let mut ptr: *mut CredentialW = std::ptr::null_mut();
        let ok = unsafe { CredReadW(target_w.as_ptr(), CRED_TYPE_GENERIC, 0, &mut ptr) };
        if ok == 0 || ptr.is_null() {
            return None;
        }
        let cred = unsafe { &*ptr };
        let bytes = if cred.credential_blob.is_null() || cred.credential_blob_size == 0 {
            Vec::new()
        } else {
            unsafe {
                std::slice::from_raw_parts(
                    cred.credential_blob,
                    cred.credential_blob_size as usize,
                )
            }
            .to_vec()
        };
        unsafe { CredFree(ptr as *mut c_void) };
        String::from_utf8(bytes).ok()
    }

    pub fn delete(target: &str) -> Result<(), String> {
        let target_w = wide(target);
        let ok = unsafe { CredDeleteW(target_w.as_ptr(), CRED_TYPE_GENERIC, 0) };
        if ok == 0 {
            let err = std::io::Error::last_os_error();
            if err.raw_os_error() == Some(ERROR_NOT_FOUND) {
                return Ok(());
            }
            return Err(format!("CredDeleteW failed: {err}"));
        }
        Ok(())
    }
}

#[cfg(not(windows))]
mod imp {
    use std::path::PathBuf;

    fn path_for(target: &str) -> PathBuf {
        let base = std::env::var_os("XDG_CONFIG_HOME")
            .map(PathBuf::from)
            .or_else(|| std::env::var_os("HOME").map(|h| PathBuf::from(h).join(".config")))
            .unwrap_or_else(|| PathBuf::from("."));
        let safe: String = target
            .chars()
            .map(|c| if c.is_ascii_alphanumeric() || c == '-' || c == '_' { c } else { '_' })
            .collect();
        base.join("orig-hub").join("credentials").join(safe)
    }

    pub fn save(target: &str, secret: &str) -> Result<(), String> {
        let path = path_for(target);
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent).map_err(|e| format!("credential dir: {e}"))?;
        }
        std::fs::write(&path, secret.as_bytes()).map_err(|e| format!("credential write: {e}"))?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o600));
        }
        Ok(())
    }

    pub fn load(target: &str) -> Option<String> {
        std::fs::read_to_string(path_for(target)).ok()
    }

    pub fn delete(target: &str) -> Result<(), String> {
        match std::fs::remove_file(path_for(target)) {
            Ok(()) => Ok(()),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
            Err(e) => Err(format!("credential delete: {e}")),
        }
    }
}

/// 保存凭据（target 为凭据项标识，secret 为 UTF-8 文本）。
pub fn save(target: &str, secret: &str) -> Result<(), String> {
    imp::save(target, secret)
}

/// 读取凭据；不存在或读取失败返回 `None`（调用方按「未连接」处理）。
pub fn load(target: &str) -> Option<String> {
    imp::load(target)
}

/// 删除凭据；不存在视为成功（幂等）。
pub fn delete(target: &str) -> Result<(), String> {
    imp::delete(target)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn credential_roundtrip_save_load_delete() {
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let target = format!("OrigHub-Test-Cred-{}-{}", std::process::id(), nanos);
        let secret = r#"{"access_token":"tok-123","base_url":"http://127.0.0.1:1"}"#;
        save(&target, secret).expect("save");
        assert_eq!(load(&target).as_deref(), Some(secret));
        delete(&target).expect("delete");
        assert_eq!(load(&target), None);
        // 幂等：再次删除不报错。
        delete(&target).expect("delete again");
    }
}
