#!/usr/bin/env python3
"""
Patches upstream `Rikorose/DeepFilterNet` (`libDF/`) for mobile C-FFI builds used by
`nitro-ui-webrtc-noise-suppression`:

  1. Adds a `capi-ll` feature in `libDF/Cargo.toml` that embeds ONLY the low-latency
     `DeepFilterNet3_ll_onnx.tar.gz` model (~36 MB) instead of also compiling the standard
     `DeepFilterNet3_onnx.tar.gz` (~8 MB) into `.rodata`.
  2. Gates `mod capi;` in `libDF/src/lib.rs` on `any(feature = "capi", feature = "capi-ll")`.
  3. Guards `DeepFilterNet3_onnx.tar.gz` `include_bytes!` in `libDF/src/tract.rs` with
     `not(feature = "default-model-ll")`.
  4. Hardens `libDF/src/capi.rs`:
       - `df_create(NULL, atten_lim, log_level)` and `df_create("", ...)` load whichever
         embedded model the library was compiled with (`DeepFilterNet3_onnx.tar.gz` for
         `--model default`, or `DeepFilterNet3_ll_onnx.tar.gz` for `--model ll`) via
         `DfParams::default()`.
       - Never panics/unwinds across the C ABI boundary (`df_create` returns `NULL` on
         error, `df_free(NULL)` is a safe no-op, and `df_process_frame` handles null
         pointers or runtime errors gracefully).
"""

from __future__ import annotations

from pathlib import Path
import sys

HARDENED_CAPI_RS = r"""use std::boxed::Box;
use std::ffi::{c_char, c_float, c_uint, CStr, CString};
use std::panic::{catch_unwind, AssertUnwindSafe};
use std::path::PathBuf;
use std::str::FromStr;

use crossbeam_channel::TryRecvError;
use ndarray::prelude::*;

use crate::logging::*;
use crate::tract::*;

pub struct DFState {
    m: crate::tract::DfTract,
    logger: Option<DfLogReceiver>,
}

impl DFState {
    fn try_new(
        model_path: Option<&str>,
        channels: usize,
        atten_lim: f32,
        log_level: Option<&str>,
    ) -> Result<Self, String> {
        let logger = if let Some(level) = log_level {
            if let Ok(parsed) = log::Level::from_str(level) {
                let (logger, log_receiver) = DfLogger::build(parsed);
                init_logger(logger);
                Some(log_receiver)
            } else {
                None
            }
        } else {
            None
        };

        let mut r_params = RuntimeParams::default_with_ch(channels);
        r_params = r_params.with_atten_lim(atten_lim).with_thresholds(
            -15.0f32, // min_db_thresh
            35.0f32,  // max_db_erb_thresh
            35.0f32,  // max_db_df_thresh
        );
        r_params = r_params.with_post_filter(0.0f32);
        r_params = r_params.with_mask_reduce(ReduceMask::MAX);

        let df_params = match model_path {
            Some(path) if !path.is_empty() => {
                DfParams::new(PathBuf::from(path)).map_err(|e| format!("{e:?}"))?
            }
            _ => DfParams::default(),
        };

        let m = DfTract::new(df_params, &r_params).map_err(|e| format!("{e:?}"))?;
        Ok(DFState { m, logger })
    }

    fn get_next_log_message(&mut self) -> Option<String> {
        if let Some(logger) = self.logger.as_ref() {
            match logger.try_recv() {
                Ok(m) => {
                    let mut prefix: String = String::new();
                    if let Some(module) = m.2 {
                        prefix.push_str(&module);
                        if let Some(lineno) = m.3 {
                            prefix.push(':');
                            prefix.push_str(&lineno.to_string())
                        }
                    }
                    let mut message = m.0.as_str().to_owned() + " | " + &m.1;
                    if !prefix.is_empty() {
                        message = prefix + " | " + &message
                    }
                    return Some(message);
                }
                Err(TryRecvError::Empty) | Err(TryRecvError::Disconnected) => return None,
            }
        }
        None
    }

    fn boxed(self) -> Box<DFState> {
        Box::new(self)
    }
}

/// Create a DeepFilterNet3 state. Passing `NULL` or `""` for `path` loads the
/// embedded model compiled into this binary (`DfParams::default()`).
/// Returns `NULL` on error instead of aborting across FFI.
#[no_mangle]
pub unsafe extern "C" fn df_create(
    path: *const c_char,
    atten_lim: f32,
    log_level: *const c_char,
) -> *mut DFState {
    let result = catch_unwind(AssertUnwindSafe(|| {
        let model_path = if path.is_null() {
            None
        } else {
            match CStr::from_ptr(path).to_str() {
                Ok(s) if !s.is_empty() => Some(s),
                Ok(_) => None,
                Err(_) => return std::ptr::null_mut(),
            }
        };
        let log_level = if log_level.is_null() {
            None
        } else {
            CStr::from_ptr(log_level).to_str().ok()
        };
        match DFState::try_new(model_path, 1, atten_lim, log_level) {
            Ok(df) => Box::into_raw(df.boxed()),
            Err(_) => std::ptr::null_mut(),
        }
    }));
    result.unwrap_or(std::ptr::null_mut())
}

#[no_mangle]
pub unsafe extern "C" fn df_get_frame_length(st: *mut DFState) -> usize {
    match st.as_mut() {
        Some(state) => state.m.hop_size,
        None => 0,
    }
}

#[no_mangle]
pub unsafe extern "C" fn df_next_log_msg(st: *mut DFState) -> *mut c_char {
    let Some(state) = st.as_mut() else {
        return std::ptr::null_mut();
    };
    if let Some(msg) = state.get_next_log_message() {
        CString::new(msg)
            .map(CString::into_raw)
            .unwrap_or(std::ptr::null_mut())
    } else {
        std::ptr::null_mut()
    }
}

#[no_mangle]
pub unsafe extern "C" fn df_free_log_msg(ptr: *mut c_char) {
    if !ptr.is_null() {
        let _ = CString::from_raw(ptr);
    }
}

#[no_mangle]
pub unsafe extern "C" fn df_set_atten_lim(st: *mut DFState, lim_db: f32) {
    if let Some(state) = st.as_mut() {
        state.m.set_atten_lim(lim_db);
    }
}

#[no_mangle]
pub unsafe extern "C" fn df_set_post_filter_beta(st: *mut DFState, beta: f32) {
    if let Some(state) = st.as_mut() {
        state.m.set_pf_beta(beta);
    }
}

#[no_mangle]
pub unsafe extern "C" fn df_process_frame(
    st: *mut DFState,
    input: *mut c_float,
    output: *mut c_float,
) -> c_float {
    let Some(state) = st.as_mut() else {
        return 0.0;
    };
    if input.is_null() || output.is_null() {
        return 0.0;
    }
    let hop = state.m.hop_size;
    let res = catch_unwind(AssertUnwindSafe(|| {
        let in_view = ArrayView2::from_shape_ptr((1, hop), input);
        let out_view = ArrayViewMut2::from_shape_ptr((1, hop), output);
        state.m.process(in_view, out_view)
    }));
    match res {
        Ok(Ok(lsnr)) => lsnr,
        _ => {
            std::ptr::copy_nonoverlapping(input, output, hop);
            0.0
        }
    }
}

#[repr(C)]
pub struct DynArray {
    array: *mut c_uint,
    length: c_uint,
}

#[no_mangle]
pub unsafe extern "C" fn df_free(model: *mut DFState) {
    if !model.is_null() {
        let _ = Box::from_raw(model);
    }
}
"""


def patch_deepfilternet(repo_root: Path) -> None:
  cargo_toml = repo_root / "libDF/Cargo.toml"
  lib_rs = repo_root / "libDF/src/lib.rs"
  tract_rs = repo_root / "libDF/src/tract.rs"
  capi_rs = repo_root / "libDF/src/capi.rs"

  for p in (cargo_toml, lib_rs, tract_rs, capi_rs):
    if not p.exists():
      raise FileNotFoundError(f"Expected DeepFilterNet file not found: {p}")

  # 1. Add `capi-ll` feature to libDF/Cargo.toml (embeds ONLY DeepFilterNet3_ll_onnx.tar.gz).
  cargo_text = cargo_toml.read_text(encoding="utf-8")
  if "capi-ll =" not in cargo_text:
    marker = 'capi = ["tract", "default-model", "dep:ndarray", "logging"]'
    if marker not in cargo_text:
      raise RuntimeError(f"Could not find capi feature line in {cargo_toml}")
    cargo_text = cargo_text.replace(
        marker,
        marker + '\ncapi-ll = ["tract", "default-model-ll", "dep:ndarray", "logging"]',
        1,
    )
    cargo_toml.write_text(cargo_text, encoding="utf-8")
    print(f"[deepfilternet] Added capi-ll feature to {cargo_toml}")

  # 2. Gate `mod capi;` on either `capi` or `capi-ll`.
  lib_text = lib_rs.read_text(encoding="utf-8")
  old_gate = '#[cfg(feature = "capi")]\nmod capi;'
  new_gate = '#[cfg(any(feature = "capi", feature = "capi-ll"))]\nmod capi;'
  if new_gate not in lib_text:
    if old_gate not in lib_text:
      raise RuntimeError(f"Could not find `{old_gate}` in {lib_rs}")
    lib_text = lib_text.replace(old_gate, new_gate, 1)
    lib_rs.write_text(lib_text, encoding="utf-8")
    print(f"[deepfilternet] Updated capi module gate in {lib_rs}")

  # 3. Prevent embedding the non-LL model when `default-model-ll` is active.
  tract_text = tract_rs.read_text(encoding="utf-8")
  old_default_cfg = (
      '        #[cfg(feature = "default-model")]\n'
      "        {\n"
      '            log::debug!("Loading model DeepFilterNet3_onnx.tar.gz");\n'
      '            DfParams::from_bytes(include_bytes!("../../models/DeepFilterNet3_onnx.tar.gz"))\n'
      '                .expect("Could not load model config")\n'
      "        }\n"
      '        #[cfg(not(feature = "default-model"))]\n'
      '        panic!("Not compiled with a default model")'
  )
  new_default_cfg = (
      '        #[cfg(all(feature = "default-model", not(feature = "default-model-ll")))]\n'
      "        {\n"
      '            log::debug!("Loading model DeepFilterNet3_onnx.tar.gz");\n'
      '            DfParams::from_bytes(include_bytes!("../../models/DeepFilterNet3_onnx.tar.gz"))\n'
      '                .expect("Could not load model config")\n'
      "        }\n"
      '        #[cfg(not(any(feature = "default-model", feature = "default-model-ll")))]\n'
      '        panic!("Not compiled with a default model")'
  )
  if new_default_cfg not in tract_text:
    if old_default_cfg not in tract_text:
      raise RuntimeError(f"Could not find Default impl for DfParams in {tract_rs}")
    tract_text = tract_text.replace(old_default_cfg, new_default_cfg, 1)
    tract_rs.write_text(tract_text, encoding="utf-8")
    print(f"[deepfilternet] Guarded non-LL model include_bytes in {tract_rs}")

  # 4. Write hardened, null-safe, panic-free capi.rs.
  capi_rs.write_text(HARDENED_CAPI_RS, encoding="utf-8")
  print(f"[deepfilternet] Wrote hardened C FFI to {capi_rs}")


def main() -> int:
  if len(sys.argv) != 2:
    print("Usage: patch-deepfilternet-capi.py <DeepFilterNet-repo-dir>", file=sys.stderr)
    return 1
  patch_deepfilternet(Path(sys.argv[1]))
  return 0


if __name__ == "__main__":
  sys.exit(main())
