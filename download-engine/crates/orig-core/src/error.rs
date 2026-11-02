use thiserror::Error;

/// 统一错误类型。
#[derive(Debug, Error)]
pub enum OrigError {
    #[error("unsupported scheme or protocol: {0}")]
    Unsupported(String),

    #[error("parse error: {0}")]
    Parse(String),

    #[error("io error: {0}")]
    Io(#[from] std::io::Error),

    #[error("download failed: {0}")]
    Download(String),

    #[error("not found: {0}")]
    NotFound(String),

    #[error("cancelled")]
    Cancelled,

    #[error("no available source for block")]
    NoSource,

    /// BUG-711：下载完成但**校验不通过**（长度不符 / 指纹算不出）。
    ///
    /// 必须是独立变体，不能塞进 `Other` —— 界面要能把「校验未通过」与「网络失败」
    /// 分开说：前者意味着「文件在这儿但不可信」，后者意味着「没下完」。
    #[error("integrity check failed: {0}")]
    Integrity(String),

    #[error("other: {0}")]
    Other(String),
}

pub type Result<T> = std::result::Result<T, OrigError>;
