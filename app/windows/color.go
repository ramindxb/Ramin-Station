package main

import (
	"encoding/base64"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"
)

func (a *application) colorDNA(action string, payload map[string]any) (map[string]any, error) {
	if err := a.beginJob(); err != nil {
		return nil, err
	}
	defer a.finishJob()
	dir, err := os.MkdirTemp("", "station-color-")
	if err != nil {
		return nil, err
	}
	defer os.RemoveAll(dir)
	home, err := os.UserHomeDir()
	if err != nil {
		return nil, err
	}
	downloads := filepath.Join(home, "Downloads")
	if action != "colorFrame" {
		if err = os.MkdirAll(downloads, 0755); err != nil {
			return nil, err
		}
		cube := stringValue(payload, "cube", "")
		if !strings.HasPrefix(cube, "TITLE ") || len(cube) > 2000000 {
			return nil, errors.New("invalid LUT")
		}
		path := filepath.Join(dir, "grade.cube")
		if action == "colorCube" {
			path = filepath.Join(downloads, filepath.Base(dir)+".cube")
		}
		f, err := os.OpenFile(path, os.O_CREATE|os.O_WRONLY|os.O_EXCL, 0600)
		if err != nil {
			return nil, err
		}
		_, err = f.WriteString(cube)
		closeErr := f.Close()
		if err != nil {
			return nil, err
		}
		if closeErr != nil {
			return nil, closeErr
		}
		if action == "colorCube" {
			return map[string]any{"path": path}, nil
		}
	}
	src := stringValue(payload, "source", "")
	ff, err := a.findExecutable("ffmpeg")
	probe, probeErr := a.findExecutable("ffprobe")
	if err != nil || probeErr != nil || !filepath.IsAbs(src) {
		return nil, errors.New("use Download > Setup to install FFmpeg and ffprobe")
	}
	if contains(photoExtensions, strings.TrimPrefix(strings.ToLower(filepath.Ext(src)), ".")) {
		return a.colorPhoto(src, dir, downloads, ff, action)
	}
	if action == "colorPhoto" {
		return nil, errors.New("choose a supported photo")
	}
	duration := a.probeDuration(src)
	args := []string{"-nostdin", "-v", "error", "-n"}
	if action == "colorFrame" {
		run := func(tool string, args ...string) ([]byte, error) {
			cmd := exec.Command(tool, args...)
			cmd.SysProcAttr = &syscall.SysProcAttr{HideWindow: true, CreationFlags: 0x08000000}
			return cmd.Output()
		}
		info, _ := run(probe, "-v", "error", "-select_streams", "v:0", "-show_entries", "stream=color_transfer,color_primaries", "-of", "csv=p=0", src)
		t, _ := payload["time"].(float64)
		data, err := run(ff, append(args, "-ss", fmt.Sprint(t), "-i", src, "-frames:v", "1", "-vf", "scale=640:360:force_original_aspect_ratio=decrease,format=rgb24", "-f", "image2pipe", "-vcodec", "png", "pipe:1")...)
		if err != nil || len(data) == 0 {
			return nil, errors.New("no frame at this time; try 0 seconds")
		}
		return map[string]any{"png": base64.StdEncoding.EncodeToString(data), "info": string(info), "duration": duration}, nil
	}
	output := filepath.Join(downloads, filepath.Base(dir)+".mp4")
	filters := "format=gbrp16le,lut3d=file=grade.cube:interp=tetrahedral,scale=trunc(iw/2)*2:trunc(ih/2)*2:out_color_matrix=bt709:out_range=tv,format=yuv420p,setparams=range=tv:color_primaries=bt709:color_trc=bt709:colorspace=bt709"
	args = append(args, "-i", src, "-map", "0:v:0", "-map", "0:a?", "-vf", filters, "-map_metadata", "-1", "-c:v", "libx264", "-crf", "16", "-color_primaries", "bt709", "-color_trc", "bt709", "-colorspace", "bt709", "-c:a", "aac", "-b:a", "256k", "-movflags", "+faststart", "-progress", "pipe:1", output)
	_, err = a.runStreaming(ff, args, "transcode", 0, 100, duration, dir)
	if err != nil || a.wasCancelled() {
		os.Remove(output)
		if a.wasCancelled() {
			return nil, errors.New("cancelled")
		}
		return nil, err
	}
	return map[string]any{"path": output}, nil
}

var rawExtensions = []string{"raw", "arw", "cr2", "cr3", "nef", "nrw", "raf", "orf", "rw2", "dng", "pef", "srw"}
var photoExtensions = append([]string{"jpg", "jpeg", "png", "heic", "heif"}, rawExtensions...)

// Decode with installed Windows Imaging Component codecs. Keep paths out of the script.
const decodePhoto = `
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName PresentationCore
$uri = [Uri]::new($env:STATION_PHOTO_PATH)
$frame = [Windows.Media.Imaging.BitmapFrame]::Create($uri)
$orientation = 1
foreach ($query in @('/app1/ifd/{ushort=274}', '/ifd/{ushort=274}')) {
  try { $v=$frame.Metadata.GetQuery($query); if ($v) { $orientation=[int]$v; break } } catch {}
}
$img = $frame
if ($frame.ColorContexts.Count -gt 0) {
  $fmt = [Windows.Media.PixelFormats]::Bgra32
  $target = [Windows.Media.ColorContext]::new($fmt)
  $img = [Windows.Media.Imaging.ColorConvertedBitmap]::new($frame,$frame.ColorContexts[0],$target,$fmt)
}
$transform = [Windows.Media.TransformGroup]::new()
if ($orientation -in 2,4,5,7) { $transform.Children.Add([Windows.Media.ScaleTransform]::new(-1,1)) }
$angle = @(0,0,0,180,180,270,90,90,270)[$orientation]
if ($angle) { $transform.Children.Add([Windows.Media.RotateTransform]::new($angle)) }
if ($transform.Children.Count) { $img=[Windows.Media.Imaging.TransformedBitmap]::new($img,$transform) }
$encoder = [Windows.Media.Imaging.PngBitmapEncoder]::new()
$encoder.Frames.Add([Windows.Media.Imaging.BitmapFrame]::Create($img))
$out = [IO.File]::Create('decoded.png')
try { $encoder.Save($out) } finally { $out.Dispose() }
`

func (a *application) colorPhoto(src, dir, downloads, ff, action string) (map[string]any, error) {
	run := func(tool string, args ...string) ([]byte, error) {
		cmd := exec.Command(tool, args...)
		cmd.Dir = dir
		cmd.Env = append(a.environment(), "STATION_PHOTO_PATH="+src)
		cmd.SysProcAttr = &syscall.SysProcAttr{HideWindow: true, CreationFlags: 0x08000000}
		return cmd.Output()
	}
	input := "decoded.png"
	if _, err := run("powershell.exe", "-NoProfile", "-NonInteractive", "-Command", decodePhoto); err != nil {
		switch strings.ToLower(filepath.Ext(src)) {
		case ".jpg", ".jpeg", ".png":
			input = src
		case ".heic", ".heif":
			return nil, errors.New("could not decode HEIC. Check HEIF and HEVC extensions or use PNG")
		default:
			decoder, err := a.findExecutable("dcraw_emu")
			if err != nil {
				return nil, errors.New("unsupported camera RAW. Check Raw Image Extension or use LibRaw dcraw_emu")
			}
			input = "developed.tiff"
			if _, err = run(decoder, "-w", "-6", "-T", "-o", "1", "-Z", input, src); err != nil {
				return nil, errors.New("could not develop this RAW photo")
			}
		}
	}
	args := []string{"-nostdin", "-v", "error", "-n", "-i", input, "-frames:v", "1", "-vf"}
	if action == "colorFrame" {
		data, err := run(ff, append(args, "scale=640:360:force_original_aspect_ratio=decrease,format=rgba", "-f", "image2pipe", "-vcodec", "png", "pipe:1")...)
		if err != nil || len(data) == 0 {
			return nil, errors.New("could not preview this photo")
		}
		return map[string]any{"png": base64.StdEncoding.EncodeToString(data), "info": "sRGB", "duration": 0, "photo": true}, nil
	}
	if action != "colorPhoto" {
		return nil, errors.New("choose photo export")
	}
	temp, err := os.CreateTemp(downloads, "Color-DNA-*.png")
	if err != nil {
		return nil, err
	}
	temp.Close()
	args[3] = "-y"
	_, err = a.runStreaming(ff, append(args, "format=gbrap16le,lut3d=file=grade.cube:interp=tetrahedral,format=rgba64be", "-update", "1", temp.Name()), "probe", 0, 100, 0, dir)
	if err != nil || a.wasCancelled() {
		os.Remove(temp.Name())
		if a.wasCancelled() {
			return nil, errors.New("cancelled")
		}
		return nil, err
	}
	return map[string]any{"path": temp.Name()}, nil
}
func (a *application) receiveColorDrop(action string, payload map[string]any) (map[string]any, error) {
	if action == "colorDropStart" {
		ext := stringValue(payload, "ext", "")
		if !contains(photoExtensions, ext) && !contains([]string{"mp4", "mov", "mkv", "avi", "m4v", "webm"}, ext) {
			return nil, errors.New("unsupported media type")
		}
		f, err := os.CreateTemp("", "station-drop-*."+ext)
		if err != nil {
			return nil, err
		}
		f.Close()
		token := filepath.Base(f.Name())
		a.colorDrops.Store(token, f.Name())
		return map[string]any{"path": f.Name(), "token": token}, nil
	}
	token := stringValue(payload, "token", "")
	path, ok := a.colorDrops.Load(token)
	if !ok {
		return nil, errors.New("unknown temporary file")
	}
	if action == "colorDropRelease" {
		if err := os.Remove(path.(string)); err != nil {
			return nil, err
		}
		a.colorDrops.Delete(token)
	} else {
		data, err := base64.StdEncoding.DecodeString(stringValue(payload, "data", ""))
		if err != nil {
			return nil, err
		}
		f, err := os.OpenFile(path.(string), os.O_WRONLY|os.O_APPEND, 0)
		if err != nil {
			return nil, err
		}
		_, err = f.Write(data)
		closeErr := f.Close()
		if err != nil {
			return nil, err
		}
		if closeErr != nil {
			return nil, closeErr
		}
	}
	return map[string]any{"ok": true}, nil
}
