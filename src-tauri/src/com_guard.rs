//! Shared RAII COM initializer for Windows background threads & spawn_blocking tasks.

#[cfg(target_os = "windows")]
use windows::Win32::Foundation::{RPC_E_CHANGED_MODE, S_FALSE, S_OK};
#[cfg(target_os = "windows")]
use windows::Win32::System::Com::{CoInitializeEx, CoUninitialize, COINIT_MULTITHREADED};

pub struct ComGuard {
    #[cfg(target_os = "windows")]
    should_uninit: bool,
}

impl ComGuard {
    #[cfg(target_os = "windows")]
    pub fn init() -> Result<Self, String> {
        unsafe {
            let hr = CoInitializeEx(None, COINIT_MULTITHREADED);
            if hr == S_OK || hr == S_FALSE {
                Ok(Self {
                    should_uninit: true,
                })
            } else if hr == RPC_E_CHANGED_MODE {
                // Already initialized on this thread in STA mode; usable without uninit.
                Ok(Self {
                    should_uninit: false,
                })
            } else {
                Err(format!("CoInitializeEx failed: {:?}", hr))
            }
        }
    }

    #[cfg(not(target_os = "windows"))]
    pub fn init() -> Result<Self, String> {
        Ok(Self {})
    }
}

impl Drop for ComGuard {
    fn drop(&mut self) {
        #[cfg(target_os = "windows")]
        if self.should_uninit {
            unsafe {
                CoUninitialize();
            }
        }
    }
}
