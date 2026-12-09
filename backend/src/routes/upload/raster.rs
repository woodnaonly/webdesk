use std::{
    fs::File,
    io::{Read, Seek, SeekFrom},
    path::Path,
};

use crate::error::{AppError, AppResult};

use super::svg::validate_safe_svg;

pub const RASTER_HEADER_INSPECT_BYTES: usize = 64 * 1024;
pub const MAX_RASTER_IMAGE_DIMENSION: u32 = 16_384;
pub const MAX_RASTER_IMAGE_PIXELS: u64 = 64_000_000;
const MAX_ICO_FRAME_COUNT: u16 = 64;
const MAX_JPEG_SEGMENTS: usize = 2048;

pub(crate) fn validate_magic_bytes(ext: &str, bytes: &[u8]) -> AppResult<()> {
    let valid = match ext {
        "png" => bytes.starts_with(&[0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A]),
        "jpg" => bytes.len() >= 3 && bytes.starts_with(&[0xFF, 0xD8, 0xFF]),
        "gif" => bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a"),
        "webp" => bytes.len() >= 12 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WEBP",
        "ico" => {
            bytes.starts_with(&[0x00, 0x00, 0x01, 0x00])
                || bytes.starts_with(&[0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A])
        }
        "svg" => {
            validate_safe_svg(bytes)?;
            true
        }
        _ => false,
    };

    if !valid {
        return Err(AppError::UnprocessableEntity(
            "文件二进制头（Magic Bytes）与所声明的图片格式不匹配".to_string(),
        ));
    }

    Ok(())
}

/// Incrementally validate raster magic bytes as soon as enough header bytes have arrived (<= 16 bytes),
/// failing fast before creating or writing to a temp file on disk.
/// Returns `Ok(true)` once validated, `Ok(false)` if more bytes are needed, or `Err(422)` on mismatch.
pub(crate) fn check_raster_magic_prefix(ext: &str, header: &[u8]) -> AppResult<bool> {
    match ext {
        "png" => {
            if header.len() < 8 {
                return Ok(false);
            }
            validate_magic_bytes(ext, header)?;
            Ok(true)
        }
        "jpg" => {
            if header.len() < 3 {
                return Ok(false);
            }
            validate_magic_bytes(ext, header)?;
            Ok(true)
        }
        "gif" => {
            if header.len() < 6 {
                return Ok(false);
            }
            validate_magic_bytes(ext, header)?;
            Ok(true)
        }
        "webp" => {
            if header.len() < 12 {
                return Ok(false);
            }
            validate_magic_bytes(ext, header)?;
            Ok(true)
        }
        "ico" => {
            if header.len() >= 4 && header.starts_with(&[0x00, 0x00, 0x01, 0x00]) {
                return Ok(true);
            }
            if header.len() < 8 {
                return Ok(false);
            }
            validate_magic_bytes(ext, header)?;
            Ok(true)
        }
        _ => {
            validate_magic_bytes(ext, header)?;
            Ok(true)
        }
    }
}

fn check_dimension_bounds(width: u32, height: u32) -> AppResult<()> {
    if width == 0 || height == 0 {
        return Err(AppError::UnprocessableEntity(
            "图片尺寸元数据无效（宽或高为 0）".to_string(),
        ));
    }
    let pixels = (width as u64).saturating_mul(height as u64);
    if width > MAX_RASTER_IMAGE_DIMENSION
        || height > MAX_RASTER_IMAGE_DIMENSION
        || pixels > MAX_RASTER_IMAGE_PIXELS
    {
        return Err(AppError::UnprocessableEntity(format!(
            "图片分辨率超出安全上限（最大单边 {MAX_RASTER_IMAGE_DIMENSION}px、最大总像素 {MAX_RASTER_IMAGE_PIXELS}）"
        )));
    }
    Ok(())
}

fn parse_png_dimensions(bytes: &[u8]) -> Option<(u32, u32)> {
    if bytes.len() < 24 || &bytes[12..16] != b"IHDR" {
        return None;
    }
    let width = u32::from_be_bytes([bytes[16], bytes[17], bytes[18], bytes[19]]);
    let height = u32::from_be_bytes([bytes[20], bytes[21], bytes[22], bytes[23]]);
    Some((width, height))
}

fn parse_gif_dimensions(bytes: &[u8]) -> Option<(u32, u32)> {
    if bytes.len() < 10 {
        return None;
    }
    let width = u16::from_le_bytes([bytes[6], bytes[7]]) as u32;
    let height = u16::from_le_bytes([bytes[8], bytes[9]]) as u32;
    Some((width, height))
}

fn parse_webp_dimensions(bytes: &[u8]) -> Option<(u32, u32)> {
    if bytes.len() < 20 || &bytes[0..4] != b"RIFF" || &bytes[8..12] != b"WEBP" {
        return None;
    }
    let chunk = &bytes[12..16];
    if chunk == b"VP8X" && bytes.len() >= 30 {
        let w = 1 + ((bytes[24] as u32) | ((bytes[25] as u32) << 8) | ((bytes[26] as u32) << 16));
        let h = 1 + ((bytes[27] as u32) | ((bytes[28] as u32) << 8) | ((bytes[29] as u32) << 16));
        return Some((w, h));
    }
    if chunk == b"VP8L" && bytes.len() >= 25 && bytes[20] == 0x2F {
        let b0 = bytes[21] as u32;
        let b1 = bytes[22] as u32;
        let b2 = bytes[23] as u32;
        let b3 = bytes[24] as u32;
        let w = 1 + (b0 | ((b1 & 0x3F) << 8));
        let h = 1 + ((b1 >> 6) | (b2 << 2) | ((b3 & 0x0F) << 10));
        return Some((w, h));
    }
    if chunk == b"VP8 "
        && bytes.len() >= 30
        && bytes[23] == 0x9D
        && bytes[24] == 0x01
        && bytes[25] == 0x2A
    {
        let w = (u16::from_le_bytes([bytes[26], bytes[27]]) & 0x3FFF) as u32;
        let h = (u16::from_le_bytes([bytes[28], bytes[29]]) & 0x3FFF) as u32;
        return Some((w, h));
    }
    None
}

fn is_jpeg_sof_marker(marker: u8) -> bool {
    matches!(
        marker,
        0xC0..=0xC3 | 0xC5..=0xC7 | 0xC9..=0xCB | 0xCD..=0xCF
    )
}

fn parse_jpeg_dimensions(bytes: &[u8]) -> Option<(u32, u32)> {
    if bytes.len() < 4 || bytes[0] != 0xFF || bytes[1] != 0xD8 {
        return None;
    }
    let mut i = 2usize;
    let mut segments_seen = 0usize;
    while i + 1 < bytes.len() && segments_seen < MAX_JPEG_SEGMENTS {
        while i < bytes.len() && bytes[i] != 0xFF {
            i += 1;
        }
        while i < bytes.len() && bytes[i] == 0xFF {
            i += 1;
        }
        if i >= bytes.len() {
            break;
        }
        let marker = bytes[i];
        i += 1;
        segments_seen += 1;
        // Standalone markers without length payload
        if marker == 0xD8 || marker == 0x01 || (0xD0..=0xD7).contains(&marker) {
            continue;
        }
        // End of Image or Start of Scan: no SOF header follows
        if marker == 0xD9 || marker == 0xDA {
            break;
        }
        if i + 1 >= bytes.len() {
            break;
        }
        let seg_len = u16::from_be_bytes([bytes[i], bytes[i + 1]]) as usize;
        if seg_len < 2 || i + seg_len > bytes.len() {
            break;
        }
        if is_jpeg_sof_marker(marker) && seg_len >= 7 && i + 7 <= bytes.len() {
            let height = u16::from_be_bytes([bytes[i + 3], bytes[i + 4]]) as u32;
            let width = u16::from_be_bytes([bytes[i + 5], bytes[i + 6]]) as u32;
            return Some((width, height));
        }
        i += seg_len;
    }
    None
}

/// Scan a staged JPEG file on disk by seeking past segment headers (`seg_len`) until locating
/// a Start-Of-Frame (`SOF`) marker. Prevents >64KB EXIF/ICC/APPn padding from bypassing
/// decompression-bomb dimension checks without reading the whole file into memory.
pub fn parse_jpeg_dimensions_from_file(path: &Path) -> Option<(u32, u32)> {
    let mut file = File::open(path).ok()?;
    let file_len = file.metadata().ok()?.len();
    if file_len < 4 {
        return None;
    }

    let mut soi = [0u8; 2];
    file.read_exact(&mut soi).ok()?;
    if soi != [0xFF, 0xD8] {
        return None;
    }

    let mut pos: u64 = 2;
    let mut byte_buf = [0u8; 1];

    for _ in 0..MAX_JPEG_SEGMENTS {
        if pos >= file_len {
            return None;
        }

        // Expect 0xFF marker prefix (skip up to a small run of fill 0xFF bytes)
        file.read_exact(&mut byte_buf).ok()?;
        pos += 1;
        if byte_buf[0] != 0xFF {
            return None;
        }

        let mut marker = 0xFFu8;
        let mut fill_count = 0usize;
        while marker == 0xFF {
            if pos >= file_len || fill_count > 64 {
                return None;
            }
            file.read_exact(&mut byte_buf).ok()?;
            pos += 1;
            marker = byte_buf[0];
            fill_count += 1;
        }

        // Standalone markers without length payload
        if marker == 0xD8 || marker == 0x01 || (0xD0..=0xD7).contains(&marker) {
            continue;
        }
        // EOI or Start of Scan: no SOF header follows
        if marker == 0xD9 || marker == 0xDA {
            return None;
        }

        if pos.saturating_add(2) > file_len {
            return None;
        }
        let mut len_buf = [0u8; 2];
        file.read_exact(&mut len_buf).ok()?;
        pos += 2;
        let seg_len = u16::from_be_bytes(len_buf) as u64;
        if seg_len < 2 {
            return None;
        }
        let payload_len = seg_len - 2;
        if pos.saturating_add(payload_len) > file_len {
            return None;
        }

        if is_jpeg_sof_marker(marker) {
            if payload_len < 5 {
                return None;
            }
            let mut sof_buf = [0u8; 5];
            file.read_exact(&mut sof_buf).ok()?;
            let height = u16::from_be_bytes([sof_buf[1], sof_buf[2]]) as u32;
            let width = u16::from_be_bytes([sof_buf[3], sof_buf[4]]) as u32;
            return Some((width, height));
        }

        file.seek(SeekFrom::Current(payload_len as i64)).ok()?;
        pos += payload_len;
    }

    None
}

const PNG_MAGIC: &[u8; 8] = &[0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A];

/// Parse width & height from a traditional ICO DIB/BMP frame (`BITMAPINFOHEADER` >= 40 bytes or
/// legacy `BITMAPCOREHEADER` == 12 bytes). In ICO DIBs, `biHeight` encodes `2 * height` (XOR + AND mask).
fn parse_ico_dib_dimensions(frame_head: &[u8], bytes_in_res: u64) -> Option<(u32, u32)> {
    if frame_head.len() < 12 {
        return None;
    }
    let header_size =
        u32::from_le_bytes([frame_head[0], frame_head[1], frame_head[2], frame_head[3]]);
    if header_size >= 40 {
        if (header_size as u64) > bytes_in_res || frame_head.len() < 40 {
            return None;
        }
        let bi_width =
            i32::from_le_bytes([frame_head[4], frame_head[5], frame_head[6], frame_head[7]]);
        let bi_height =
            i32::from_le_bytes([frame_head[8], frame_head[9], frame_head[10], frame_head[11]]);
        if bi_width <= 0 || bi_height == 0 {
            return None;
        }
        let width = bi_width as u32;
        let height = bi_height.unsigned_abs() / 2;
        if height == 0 {
            return None;
        }
        Some((width, height))
    } else if header_size == 12 {
        if bytes_in_res < 12 {
            return None;
        }
        let width = u16::from_le_bytes([frame_head[4], frame_head[5]]) as u32;
        let height = (u16::from_le_bytes([frame_head[6], frame_head[7]]) as u32) / 2;
        if width == 0 || height == 0 {
            return None;
        }
        Some((width, height))
    } else {
        None
    }
}

fn validate_ico_directory_bytes(bytes: &[u8]) -> AppResult<()> {
    if bytes.len() < 6 || !bytes.starts_with(&[0x00, 0x00, 0x01, 0x00]) {
        return Err(AppError::UnprocessableEntity(
            "无法解析 ICO 图标元数据".to_string(),
        ));
    }
    let frame_count = u16::from_le_bytes([bytes[4], bytes[5]]);
    if frame_count == 0 {
        return Err(AppError::UnprocessableEntity(
            "ICO 图标元数据无效（帧数为 0）".to_string(),
        ));
    }
    if frame_count > MAX_ICO_FRAME_COUNT {
        return Err(AppError::UnprocessableEntity(format!(
            "ICO 图标帧数量超出安全上限（最多 {MAX_ICO_FRAME_COUNT} 帧）"
        )));
    }
    let dir_end = 6usize + (frame_count as usize) * 16;
    if bytes.len() < dir_end {
        return Err(AppError::UnprocessableEntity(
            "ICO 图标目录元数据不完整".to_string(),
        ));
    }
    for idx in 0..(frame_count as usize) {
        let entry_start = 6 + idx * 16;
        let bytes_in_res = u32::from_le_bytes([
            bytes[entry_start + 8],
            bytes[entry_start + 9],
            bytes[entry_start + 10],
            bytes[entry_start + 11],
        ]) as usize;
        let image_offset = u32::from_le_bytes([
            bytes[entry_start + 12],
            bytes[entry_start + 13],
            bytes[entry_start + 14],
            bytes[entry_start + 15],
        ]) as usize;
        if bytes_in_res == 0 || image_offset < dir_end {
            return Err(AppError::UnprocessableEntity(
                "ICO 图标帧偏移或长度元数据无效".to_string(),
            ));
        }
        if image_offset.saturating_add(8) <= bytes.len() {
            let frame_slice = &bytes[image_offset..];
            if frame_slice.starts_with(PNG_MAGIC) {
                let (w, h) = parse_png_dimensions(frame_slice).ok_or_else(|| {
                    AppError::UnprocessableEntity("无法解析 ICO 内嵌 PNG 帧尺寸元数据".to_string())
                })?;
                check_dimension_bounds(w, h)?;
            } else if frame_slice.len() >= 12 {
                let (w, h) = parse_ico_dib_dimensions(frame_slice, bytes_in_res as u64)
                    .ok_or_else(|| {
                        AppError::UnprocessableEntity(
                            "无法解析 ICO 内嵌 BMP/DIB 帧尺寸元数据".to_string(),
                        )
                    })?;
                check_dimension_bounds(w, h)?;
            }
        }
    }
    Ok(())
}

/// Inspect every `ICONDIRENTRY` in a staged `.ico` file on disk, seeking directly to each frame's
/// `image_offset` and verifying embedded PNG frames against `check_dimension_bounds` (blocks PNG-in-ICO
/// decompression bombs even when hidden past the initial 64KB inspect buffer).
pub fn validate_ico_file_dimensions(path: &Path) -> AppResult<()> {
    let mut file = File::open(path)
        .map_err(|e| AppError::Internal(format!("open staged ico file failed: {e}")))?;
    let file_len = file
        .metadata()
        .map_err(|e| AppError::Internal(format!("stat staged ico file failed: {e}")))?
        .len();

    let mut header = [0u8; 6];
    file.read_exact(&mut header)
        .map_err(|_| AppError::UnprocessableEntity("无法解析 ICO 图标元数据".to_string()))?;
    if !header.starts_with(&[0x00, 0x00, 0x01, 0x00]) {
        return Err(AppError::UnprocessableEntity(
            "无法解析 ICO 图标元数据".to_string(),
        ));
    }

    let frame_count = u16::from_le_bytes([header[4], header[5]]);
    if frame_count == 0 {
        return Err(AppError::UnprocessableEntity(
            "ICO 图标元数据无效（帧数为 0）".to_string(),
        ));
    }
    if frame_count > MAX_ICO_FRAME_COUNT {
        return Err(AppError::UnprocessableEntity(format!(
            "ICO 图标帧数量超出安全上限（最多 {MAX_ICO_FRAME_COUNT} 帧）"
        )));
    }

    let dir_bytes_len = (frame_count as usize) * 16;
    let dir_end = 6u64 + dir_bytes_len as u64;
    if file_len < dir_end {
        return Err(AppError::UnprocessableEntity(
            "ICO 图标目录元数据不完整".to_string(),
        ));
    }

    let mut dir_buf = vec![0u8; dir_bytes_len];
    file.read_exact(&mut dir_buf)
        .map_err(|_| AppError::UnprocessableEntity("ICO 图标目录元数据不完整".to_string()))?;

    for idx in 0..(frame_count as usize) {
        let entry = &dir_buf[idx * 16..(idx + 1) * 16];
        let bytes_in_res = u32::from_le_bytes([entry[8], entry[9], entry[10], entry[11]]) as u64;
        let image_offset = u32::from_le_bytes([entry[12], entry[13], entry[14], entry[15]]) as u64;
        if bytes_in_res == 0
            || image_offset < dir_end
            || image_offset
                .checked_add(bytes_in_res)
                .is_none_or(|end| end > file_len)
        {
            return Err(AppError::UnprocessableEntity(
                "ICO 图标帧偏移或长度元数据无效".to_string(),
            ));
        }

        file.seek(SeekFrom::Start(image_offset))
            .map_err(|_| AppError::UnprocessableEntity("ICO 图标帧偏移元数据无效".to_string()))?;
        let to_read = bytes_in_res.min(40) as usize;
        let mut frame_head = [0u8; 40];
        file.read_exact(&mut frame_head[..to_read]).map_err(|_| {
            AppError::UnprocessableEntity("无法读取 ICO 图标帧头部数据".to_string())
        })?;

        if to_read >= 8 && &frame_head[..8] == PNG_MAGIC {
            let (w, h) = parse_png_dimensions(&frame_head[..to_read]).ok_or_else(|| {
                AppError::UnprocessableEntity("无法解析 ICO 内嵌 PNG 帧尺寸元数据".to_string())
            })?;
            check_dimension_bounds(w, h)?;
        } else {
            let (w, h) = parse_ico_dib_dimensions(&frame_head[..to_read], bytes_in_res)
                .ok_or_else(|| {
                    AppError::UnprocessableEntity(
                        "无法解析 ICO 内嵌 BMP/DIB 帧尺寸元数据".to_string(),
                    )
                })?;
            check_dimension_bounds(w, h)?;
        }
    }

    Ok(())
}

/// Fail-closed inspection of raster image header dimensions to reject pixel-flood / decompression-bomb
/// uploads as well as truncated or malformed headers lacking parseable dimensions.
pub fn validate_raster_dimensions(ext: &str, header_bytes: &[u8]) -> AppResult<()> {
    match ext {
        "png" => {
            let (w, h) = parse_png_dimensions(header_bytes).ok_or_else(|| {
                AppError::UnprocessableEntity("无法解析 PNG 图片尺寸元数据".to_string())
            })?;
            check_dimension_bounds(w, h)?;
        }
        "gif" => {
            let (w, h) = parse_gif_dimensions(header_bytes).ok_or_else(|| {
                AppError::UnprocessableEntity("无法解析 GIF 图片尺寸元数据".to_string())
            })?;
            check_dimension_bounds(w, h)?;
        }
        "webp" => {
            let (w, h) = parse_webp_dimensions(header_bytes).ok_or_else(|| {
                AppError::UnprocessableEntity("无法解析 WebP 图片尺寸元数据".to_string())
            })?;
            check_dimension_bounds(w, h)?;
        }
        "jpg" => {
            let (w, h) = parse_jpeg_dimensions(header_bytes).ok_or_else(|| {
                AppError::UnprocessableEntity("无法解析 JPEG 图片尺寸元数据".to_string())
            })?;
            check_dimension_bounds(w, h)?;
        }
        "ico" => {
            if header_bytes.starts_with(PNG_MAGIC) {
                let (w, h) = parse_png_dimensions(header_bytes).ok_or_else(|| {
                    AppError::UnprocessableEntity(
                        "无法解析 PNG 格式 ICO 图标尺寸元数据".to_string(),
                    )
                })?;
                check_dimension_bounds(w, h)?;
            } else {
                validate_ico_directory_bytes(header_bytes)?;
            }
        }
        _ => {
            return Err(AppError::UnprocessableEntity(
                "不支持的光栅图片格式".to_string(),
            ));
        }
    }
    Ok(())
}

/// Validate raster dimensions for a staged file on disk (fail-closed).
/// For JPEG files whose SOF lies beyond the initial 64KB inspect buffer (e.g. >64KB EXIF/ICC APPn
/// segments), seeks segment-by-segment directly through the staged file on disk.
/// For ICO files, seeks directly to each `ICONDIRENTRY` offset to verify embedded PNG frames.
pub async fn validate_raster_file_dimensions(
    ext: &str,
    staged_path: &Path,
    header_bytes: &[u8],
) -> AppResult<()> {
    if ext == "jpg" {
        if let Some((w, h)) = parse_jpeg_dimensions(header_bytes) {
            return check_dimension_bounds(w, h);
        }
        let path_owned = staged_path.to_path_buf();
        let dims =
            tokio::task::spawn_blocking(move || parse_jpeg_dimensions_from_file(&path_owned))
                .await
                .map_err(|e| AppError::Internal(format!("JPEG dimension scan task failed: {e}")))?;
        let (w, h) = dims.ok_or_else(|| {
            AppError::UnprocessableEntity("无法解析 JPEG 图片尺寸元数据".to_string())
        })?;
        return check_dimension_bounds(w, h);
    }

    if ext == "ico" && !header_bytes.starts_with(PNG_MAGIC) {
        let path_owned = staged_path.to_path_buf();
        return tokio::task::spawn_blocking(move || validate_ico_file_dimensions(&path_owned))
            .await
            .map_err(|e| AppError::Internal(format!("ICO dimension scan task failed: {e}")))?;
    }

    validate_raster_dimensions(ext, header_bytes)
}

#[cfg(test)]
mod tests {
    use super::*;
    use uuid::Uuid;

    fn build_valid_png_header(w: u32, h: u32) -> Vec<u8> {
        let mut buf = Vec::with_capacity(24);
        buf.extend_from_slice(&[0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A]);
        buf.extend_from_slice(&13u32.to_be_bytes());
        buf.extend_from_slice(b"IHDR");
        buf.extend_from_slice(&w.to_be_bytes());
        buf.extend_from_slice(&h.to_be_bytes());
        buf
    }

    fn build_jpeg_with_large_exif(app1_count: usize, width: u16, height: u16) -> Vec<u8> {
        let mut buf = Vec::new();
        // SOI
        buf.extend_from_slice(&[0xFF, 0xD8]);
        // Multiple large APP1 (EXIF) segments exceeding 64KB total
        for _ in 0..app1_count {
            buf.extend_from_slice(&[0xFF, 0xE1]);
            let seg_len: u16 = 40_000;
            buf.extend_from_slice(&seg_len.to_be_bytes());
            buf.resize(buf.len() + (seg_len as usize - 2), 0x45);
        }
        // SOF0 marker with dimensions
        buf.extend_from_slice(&[0xFF, 0xC0]);
        let sof_len: u16 = 11;
        buf.extend_from_slice(&sof_len.to_be_bytes());
        buf.push(8); // precision
        buf.extend_from_slice(&height.to_be_bytes());
        buf.extend_from_slice(&width.to_be_bytes());
        buf.extend_from_slice(&[1, 1, 0x11, 0]);
        // EOI
        buf.extend_from_slice(&[0xFF, 0xD9]);
        buf
    }

    #[test]
    fn fail_closed_rejects_truncated_headers_without_dimensions() {
        // 8-byte PNG signature without IHDR MUST fail closed
        assert!(validate_raster_dimensions(
            "png",
            &[0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A]
        )
        .is_err());
        // Valid 24-byte PNG passes
        assert!(validate_raster_dimensions("png", &build_valid_png_header(64, 64)).is_ok());
        // Truncated GIF without width/height MUST fail closed
        assert!(validate_raster_dimensions("gif", b"GIF89a").is_err());
        // Truncated WebP without VP8/VP8L/VP8X chunk MUST fail closed
        assert!(validate_raster_dimensions("webp", b"RIFF\x10\x00\x00\x00WEBP").is_err());
        // JPEG with only SOI + APP0 and no SOF MUST fail closed
        assert!(validate_raster_dimensions(
            "jpg",
            &[0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x04, 0x00, 0x00]
        )
        .is_err());
        // ICO with 0 frames MUST fail closed
        assert!(validate_raster_dimensions("ico", &[0x00, 0x00, 0x01, 0x00, 0x00, 0x00]).is_err());
    }

    #[tokio::test]
    async fn jpeg_seek_detects_pixel_bomb_hidden_after_large_exif_and_accepts_valid_large_exif() {
        let dir = std::env::temp_dir().join(format!("webdesk-jpeg-seek-{}", Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();

        // 1. Pixel bomb (20000x20000) hidden after 80KB of APP1 EXIF padding (> 64KB inspect buffer)
        let bomb_bytes = build_jpeg_with_large_exif(2, 20_000, 20_000);
        assert!(bomb_bytes.len() > RASTER_HEADER_INSPECT_BYTES);
        let bomb_path = dir.join("bomb.jpg");
        std::fs::write(&bomb_path, &bomb_bytes).unwrap();
        let header_64k = &bomb_bytes[..RASTER_HEADER_INSPECT_BYTES];
        assert!(parse_jpeg_dimensions(header_64k).is_none());
        let bomb_res = validate_raster_file_dimensions("jpg", &bomb_path, header_64k).await;
        assert!(
            bomb_res.is_err(),
            "JPEG pixel bomb hidden past 64KB EXIF must be rejected via file seek"
        );

        // 2. Normal 1920x1080 JPEG after 80KB of APP1 EXIF padding MUST pass via file seek
        let ok_bytes = build_jpeg_with_large_exif(2, 1920, 1080);
        let ok_path = dir.join("valid_exif.jpg");
        std::fs::write(&ok_path, &ok_bytes).unwrap();
        let ok_header_64k = &ok_bytes[..RASTER_HEADER_INSPECT_BYTES];
        assert!(
            validate_raster_file_dimensions("jpg", &ok_path, ok_header_64k)
                .await
                .is_ok(),
            "Valid JPEG with >64KB EXIF must pass via file seek"
        );

        // 3. Truncated JPEG >64KB EXIF with NO SOF at all MUST fail closed
        let mut no_sof = build_jpeg_with_large_exif(2, 100, 100);
        no_sof.truncate(80_010);
        let no_sof_path = dir.join("no_sof.jpg");
        std::fs::write(&no_sof_path, &no_sof).unwrap();
        assert!(
            validate_raster_file_dimensions(
                "jpg",
                &no_sof_path,
                &no_sof[..RASTER_HEADER_INSPECT_BYTES]
            )
            .await
            .is_err(),
            "Malformed JPEG lacking SOF must fail closed"
        );

        let _ = std::fs::remove_dir_all(&dir);
    }
}
