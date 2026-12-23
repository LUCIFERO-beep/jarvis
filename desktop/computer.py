#!/usr/bin/env python
"""J.A.R.V.I.S computer-use helper (Windows).

Driven by src/computer/index.js.  Every subcommand prints one JSON object on
stdout.  Coordinates are PHYSICAL screen pixels (the process is DPI aware) so
they line up with the overlay's own computer_* tools and screenshots.

Subcommands:
  info                      screen size, cursor, foreground window, windows
  windows                   list visible top-level windows
  focus  --json {...}       bring a window to the foreground (hwnd or title)
  shot   --out FILE [--region l,t,w,h] [--marks JSON] [--scale S]
  act    --json {...}       mouse / keyboard action
  ui     --json {...}       accessibility (UI Automation) tree of a window

Keep this file ASCII-only: it is parsed by Python with the default encoding.
"""
import sys, os, json, time, ctypes
from ctypes import wintypes

try:
    ctypes.windll.shcore.SetProcessDpiAwareness(2)
except Exception:
    try:
        ctypes.windll.user32.SetProcessDPIAware()
    except Exception:
        pass

user32 = ctypes.windll.user32

INTERACTIVE = {
    'ButtonControl', 'CheckBoxControl', 'RadioButtonControl', 'ComboBoxControl', 'EditControl',
    'HyperlinkControl', 'MenuItemControl', 'TabItemControl', 'ListItemControl', 'TreeItemControl',
    'SliderControl', 'SpinnerControl', 'DataItemControl', 'Button', 'CheckBox', 'RadioButton',
    'ComboBox', 'Edit', 'Hyperlink', 'MenuItem', 'TabItem', 'ListItem', 'TreeItem', 'Slider', 'Spinner',
}


def out(obj):
    sys.stdout.write(json.dumps(obj, ensure_ascii=True))
    sys.stdout.flush()


def arg_json(args):
    """JSON payload passed either inline (--json) or through a file (--json-file), which
    avoids every shell-quoting problem on Windows."""
    path = args.get('json-file')
    if path:
        with open(path, 'r', encoding='utf-8') as f:
            return json.load(f)
    return json.loads(args.get('json') or '{}')


def foreground():
    hwnd = user32.GetForegroundWindow()
    n = user32.GetWindowTextLengthW(hwnd)
    buf = ctypes.create_unicode_buffer(n + 2)
    user32.GetWindowTextW(hwnd, buf, n + 1)
    return int(hwnd), buf.value


def list_windows():
    res = []
    proc = ctypes.WINFUNCTYPE(ctypes.c_bool, wintypes.HWND, wintypes.LPARAM)

    def cb(hwnd, lparam):
        try:
            if not user32.IsWindowVisible(hwnd):
                return True
            n = user32.GetWindowTextLengthW(hwnd)
            if n <= 0:
                return True
            buf = ctypes.create_unicode_buffer(n + 2)
            user32.GetWindowTextW(hwnd, buf, n + 1)
            title = buf.value.strip()
            if not title:
                return True
            r = wintypes.RECT()
            user32.GetWindowRect(hwnd, ctypes.byref(r))
            pid = wintypes.DWORD(0)
            user32.GetWindowThreadProcessId(hwnd, ctypes.byref(pid))
            res.append({
                'hwnd': int(hwnd), 'title': title, 'pid': int(pid.value),
                'x': int(r.left), 'y': int(r.top), 'w': int(r.right - r.left), 'h': int(r.bottom - r.top),
                'minimized': bool(user32.IsIconic(hwnd)),
            })
        except Exception:
            pass
        return True

    user32.EnumWindows(proc(cb), 0)
    fg, _ = foreground()
    for w in res:
        w['foreground'] = w['hwnd'] == fg
    res.sort(key=lambda w: (not w['foreground'], -(w['w'] * w['h'])))
    return res


def screen_size():
    return int(user32.GetSystemMetrics(0)), int(user32.GetSystemMetrics(1))


def cursor():
    pt = wintypes.POINT()
    user32.GetCursorPos(ctypes.byref(pt))
    return int(pt.x), int(pt.y)


def cmd_info(_):
    w, h = screen_size()
    cx, cy = cursor()
    fg, title = foreground()
    out({'ok': True, 'screen': {'width': w, 'height': h}, 'cursor': {'x': cx, 'y': cy}, 'foreground': {'hwnd': fg, 'title': title}, 'windows': list_windows()[:25]})


def cmd_windows(_):
    out({'ok': True, 'windows': list_windows()})


def find_window(spec):
    windows = list_windows()
    hwnd = spec.get('hwnd')
    title = (spec.get('title') or '').strip().lower()
    if hwnd:
        for w in windows:
            if w['hwnd'] == int(hwnd):
                return w
        return None
    if not title:
        return None
    for w in windows:
        if w['title'].lower() == title:
            return w
    for w in windows:
        if title in w['title'].lower():
            return w
    return None


def cmd_focus(args):
    spec = arg_json(args)
    w = find_window(spec)
    if not w:
        out({'ok': False, 'error': 'window not found'})
        return
    hwnd = w['hwnd']
    try:
        if w.get('minimized'):
            user32.ShowWindow(hwnd, 9)  # SW_RESTORE
        fg = user32.GetForegroundWindow()
        cur_tid = user32.GetWindowThreadProcessId(fg, None)
        tgt_tid = user32.GetWindowThreadProcessId(hwnd, None)
        my_tid = ctypes.windll.kernel32.GetCurrentThreadId()
        user32.AttachThreadInput(my_tid, cur_tid, True)
        user32.AttachThreadInput(my_tid, tgt_tid, True)
        user32.BringWindowToTop(hwnd)
        user32.SetForegroundWindow(hwnd)
        user32.SetFocus(hwnd)
        user32.AttachThreadInput(my_tid, cur_tid, False)
        user32.AttachThreadInput(my_tid, tgt_tid, False)
        time.sleep(0.15)
    except Exception as e:
        out({'ok': False, 'error': str(e)})
        return
    fg, title = foreground()
    out({'ok': fg == hwnd, 'hwnd': hwnd, 'title': w['title'], 'foreground': title, 'was': fg})


def cmd_shot(args):
    from PIL import Image, ImageGrab, ImageDraw
    out_path = args.get('out')
    if not out_path:
        out({'ok': False, 'error': '--out required'})
        return
    region = args.get('region')
    bbox = None
    if region:
        l, t, w, h = [int(float(v)) for v in region.split(',')]
        bbox = (l, t, l + w, t + h)
    img = ImageGrab.grab(bbox=bbox, all_screens=False)
    marks = args.get('marks')
    if args.get('marks-file'):
        try:
            with open(args['marks-file'], 'r', encoding='utf-8') as f:
                marks = f.read()
        except Exception:
            marks = None
    if marks:
        try:
            items = json.loads(marks)
            d = ImageDraw.Draw(img)
            ox, oy = (bbox[0], bbox[1]) if bbox else (0, 0)
            for it in items:
                x, y, w, h = it['x'] - ox, it['y'] - oy, it['w'], it['h']
                col = (255, 60, 90)
                try:
                    d.rectangle([x, y, x + w, y + h], outline=col, width=2)
                    label = str(it.get('label', ''))
                    if label:
                        tw = 8 + 7 * len(label)
                        ty = y - 16 if y - 16 >= 0 else y
                        d.rectangle([x, ty, x + tw, ty + 16], fill=col)
                        d.text((x + 4, ty + 2), label, fill=(255, 255, 255))
                except Exception:
                    pass
        except Exception as e:
            pass
    scale = float(args.get('scale') or 1)
    if scale and abs(scale - 1.0) > 0.01:
        img = img.resize((max(1, int(img.width * scale)), max(1, int(img.height * scale))))
    os.makedirs(os.path.dirname(os.path.abspath(out_path)), exist_ok=True)
    img.save(out_path)
    cx, cy = cursor()
    fg, title = foreground()
    out({'ok': True, 'file': out_path, 'width': img.width, 'height': img.height, 'cursor': {'x': cx, 'y': cy}, 'foreground': title, 'capturedAt': int(time.time() * 1000)})


KEYMAP = {
    'win': 'winleft', 'windows': 'winleft', 'cmd': 'winleft', 'command': 'winleft', 'meta': 'winleft', 'super': 'winleft',
    'return': 'enter', 'escape': 'esc', 'del': 'delete', 'ins': 'insert', 'pgup': 'pageup', 'pgdn': 'pagedown',
    'control': 'ctrl', 'option': 'alt', 'spacebar': 'space', 'bksp': 'backspace',
}


def norm_key(k):
    k = str(k).strip()
    low = k.lower()
    if low in KEYMAP:
        return KEYMAP[low]
    if len(k) == 1:
        return low if low.isalpha() else k
    return low


def set_clipboard(text):
    import win32clipboard
    last = None
    for _ in range(8):
        try:
            win32clipboard.OpenClipboard()
            try:
                win32clipboard.EmptyClipboard()
                win32clipboard.SetClipboardData(win32clipboard.CF_UNICODETEXT, text)
            finally:
                win32clipboard.CloseClipboard()
            return True
        except Exception as e:
            last = e
            time.sleep(0.06)
    raise last or RuntimeError('clipboard busy')


def cmd_act(args):
    spec = arg_json(args)
    action = spec.get('action')
    # Importing pyautogui is slow; only do it for real actions. The fail-safe (mouse in the
    # top-left corner aborts) stays enabled as the emergency stop.
    import pyautogui
    pyautogui.FAILSAFE = True
    pyautogui.PAUSE = float(spec.get('pause', 0.04))
    button = spec.get('button') or 'left'
    if button not in ('left', 'right', 'middle'):
        button = 'left'
    try:
        x = spec.get('x'); y = spec.get('y')
        if action == 'move':
            pyautogui.moveTo(float(x), float(y), duration=float(spec.get('duration', 0.18)), tween=pyautogui.easeInOutQuad)
        elif action == 'click':
            clicks = max(1, min(int(spec.get('clicks', 1)), 3))
            if x is not None and y is not None:
                pyautogui.moveTo(float(x), float(y), duration=float(spec.get('duration', 0.12)))
                time.sleep(0.05)
            pyautogui.click(button=button, clicks=clicks, interval=float(spec.get('interval', 0.09)))
        elif action == 'drag':
            x2 = spec.get('x2'); y2 = spec.get('y2')
            if None in (x, y, x2, y2):
                raise ValueError('drag needs x, y, x2, y2')
            pyautogui.moveTo(float(x), float(y), duration=0.15)
            pyautogui.dragTo(float(x2), float(y2), duration=float(spec.get('duration', 0.5)), button=button)
        elif action == 'scroll':
            amount = int(spec.get('amount', 3))
            if x is not None and y is not None:
                pyautogui.moveTo(float(x), float(y), duration=0.1)
            if spec.get('horizontal'):
                pyautogui.hscroll(amount)
            else:
                pyautogui.scroll(amount)
        elif action == 'type':
            text = str(spec.get('text', ''))
            if not text:
                raise ValueError('type needs text')
            if all(ord(c) < 128 for c in text):
                pyautogui.write(text, interval=float(spec.get('interval', 0.012)))
            else:
                set_clipboard(text)
                time.sleep(0.06)
                pyautogui.hotkey('ctrl', 'v')
                time.sleep(0.08)
        elif action == 'key':
            key = spec.get('key') or spec.get('keys') or ''
            parts = [norm_key(p) for p in str(key).replace(' ', '+').split('+') if p]
            if not parts:
                raise ValueError('key needs a key name or combo like ctrl+l')
            if len(parts) == 1:
                pyautogui.press(parts[0], presses=max(1, int(spec.get('count', 1))), interval=float(spec.get('interval', 0.05)))
            else:
                pyautogui.hotkey(*parts)
        elif action == 'paste':
            text = str(spec.get('text', ''))
            set_clipboard(text)
            time.sleep(0.06)
            pyautogui.hotkey('ctrl', 'v')
        else:
            raise ValueError('unknown action: %s' % action)
        time.sleep(float(spec.get('settle', 0.12)))
        cx, cy = cursor()
        _, title = foreground()
        out({'ok': True, 'action': action, 'cursor': {'x': cx, 'y': cy}, 'foreground': title})
    except Exception as e:
        cx, cy = cursor()
        out({'ok': False, 'action': action, 'error': '%s: %s' % (type(e).__name__, e), 'cursor': {'x': cx, 'y': cy}})


def cmd_ui(args):
    spec = arg_json(args)
    import uiautomation as auto
    max_n = int(spec.get('max', 60))
    flt = (spec.get('filter') or '').strip().lower()
    include_all = bool(spec.get('all'))
    want = spec.get('window')
    try:
        if want:
            w = find_window({'title': want}) if not isinstance(want, int) else {'hwnd': want}
            if not w:
                out({'ok': False, 'error': 'window not found'})
                return
            root = auto.ControlFromHandle(w['hwnd'])
        else:
            root = auto.GetForegroundControl()
        rect = root.BoundingRectangle
        title = root.Name or ''
        results = []
        truncated = False
        queue = [(root, 0)]
        seen = 0
        while queue and len(results) < max_n:
            ctrl, depth = queue.pop(0)
            seen += 1
            if seen > 1500:
                truncated = True
                break
            try:
                children = ctrl.GetChildren()
            except Exception:
                children = []
            if depth < int(spec.get('depth', 6)):
                for ch in children:
                    queue.append((ch, depth + 1))
            if depth == 0:
                continue
            try:
                ctype = ctrl.ControlTypeName or ''
                name = (ctrl.Name or '').strip().replace('\r', ' ').replace('\n', ' ')[:120]
                r = ctrl.BoundingRectangle
                left, top, right, bottom = int(r.left), int(r.top), int(r.right), int(r.bottom)
                ww, hh = right - left, bottom - top
                if ww < 3 or hh < 3:
                    continue
                if ctrl.IsOffscreen:
                    continue
                if not include_all and ctype not in INTERACTIVE:
                    continue
                if flt and flt not in name.lower() and flt not in ctype.lower():
                    continue
                if not name and ctype == 'EditControl':
                    name = '(edit)'
                if not name:
                    continue
                enabled = True
                try:
                    enabled = bool(ctrl.IsEnabled)
                except Exception:
                    pass
                results.append({
                    'type': ctype.replace('Control', ''), 'name': name,
                    'x': left, 'y': top, 'w': ww, 'h': hh, 'cx': left + ww // 2, 'cy': top + hh // 2,
                    'enabled': enabled,
                })
            except Exception:
                continue
        out({'ok': True, 'window': title, 'bounds': {'x': int(rect.left), 'y': int(rect.top), 'w': int(rect.right - rect.left), 'h': int(rect.bottom - rect.top)}, 'elements': results, 'truncated': truncated})
    except Exception as e:
        out({'ok': False, 'error': '%s: %s' % (type(e).__name__, e)})


def main():
    if len(sys.argv) < 2:
        out({'ok': False, 'error': 'no subcommand'})
        return
    cmd = sys.argv[1]
    args = {}
    i = 2
    while i < len(sys.argv):
        a = sys.argv[i]
        if a.startswith('--') and i + 1 < len(sys.argv):
            args[a[2:]] = sys.argv[i + 1]
            i += 2
        else:
            i += 1
    try:
        if cmd == 'info':
            cmd_info(args)
        elif cmd == 'windows':
            cmd_windows(args)
        elif cmd == 'focus':
            cmd_focus(args)
        elif cmd == 'shot':
            cmd_shot(args)
        elif cmd == 'act':
            cmd_act(args)
        elif cmd == 'ui':
            cmd_ui(args)
        else:
            out({'ok': False, 'error': 'unknown subcommand ' + cmd})
    except Exception as e:
        out({'ok': False, 'error': '%s: %s' % (type(e).__name__, e)})


if __name__ == '__main__':
    main()
