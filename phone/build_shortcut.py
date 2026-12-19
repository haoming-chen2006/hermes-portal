#!/usr/bin/env python3
"""Build and sign the "Hermes Voice" iOS Shortcut.

  python3 phone/build_shortcut.py            # writes + signs phone/Hermes Voice.shortcut
  python3 phone/build_shortcut.py --unsigned # just the plist (phone/Hermes Voice.unsigned.shortcut)

Flow: ask-on-import for portal URL + bearer token -> loop { Record Audio (tap to stop) ->
POST multipart to /api/voice with session_id -> keep session_id -> speak reply (on-device
voice, or play the portal's OpenAI-TTS mp3 when SPEAK_WITH="portal") }. Cancel the recording
to end the conversation.
"""

from __future__ import annotations

import argparse
import plistlib
import subprocess
import sys
import uuid
from pathlib import Path
from typing import Any

HERE = Path(__file__).resolve().parent
NAME = "Hermes Voice"
TURNS = 20
OBJ = "￼"  # Shortcuts' placeholder character for an inline variable


def uid() -> str:
    return str(uuid.uuid4()).upper()


def var(name: str) -> dict[str, Any]:
    return {"Type": "Variable", "VariableName": name}


def out(output_uuid: str, output_name: str) -> dict[str, Any]:
    return {"Type": "ActionOutput", "OutputUUID": output_uuid, "OutputName": output_name}


def attachment(ref: dict[str, Any]) -> dict[str, Any]:
    return {"Value": ref, "WFSerializationType": "WFTextTokenAttachment"}


def text(*parts: str | dict[str, Any]) -> dict[str, Any]:
    """A token string: literal pieces and variable/output refs, concatenated."""
    s, attachments = "", {}
    for part in parts:
        if isinstance(part, str):
            s += part
        else:
            attachments[f"{{{len(s)}, 1}}"] = part
            s += OBJ
    return {
        "Value": {"string": s, "attachmentsByRange": attachments},
        "WFSerializationType": "WFTextTokenString",
    }


def field(key: str, value: dict[str, Any]) -> dict[str, Any]:
    return {"WFItemType": 0, "WFKey": text(key), "WFValue": value}


def file_field(key: str, ref: dict[str, Any]) -> dict[str, Any]:
    # WFItemType 5 = file; its attachment is wrapped one level deeper than text values.
    value = {"Value": attachment(ref), "WFSerializationType": "WFTokenAttachmentParameterState"}
    return {"WFItemType": 5, "WFKey": text(key), "WFValue": value}


def fields(*items: dict[str, Any]) -> dict[str, Any]:
    return {
        "Value": {"WFDictionaryFieldValueItems": list(items)},
        "WFSerializationType": "WFDictionaryFieldValue",
    }


def action(identifier: str, **params: Any) -> dict[str, Any]:
    return {
        "WFWorkflowActionIdentifier": f"is.workflow.actions.{identifier}",
        "WFWorkflowActionParameters": params,
    }


def build(speak_with: str = "device") -> dict[str, Any]:
    url_text, token_text = uid(), uid()
    rec, post, sess, reply, audio_url, audio = uid(), uid(), uid(), uid(), uid(), uid()
    loop = uid()
    tts_flag = "1" if speak_with == "portal" else "0"

    actions = [
        action("gettext", UUID=url_text, WFTextActionText="https://YOUR-PORTAL-HOST"),
        action(
            "setvariable", WFVariableName="PortalURL", WFInput=attachment(out(url_text, "Text"))
        ),
        action("gettext", UUID=token_text, WFTextActionText="PASTE-PORTAL-TOKEN"),
        action("setvariable", WFVariableName="Token", WFInput=attachment(out(token_text, "Text"))),
        action(
            "repeat.count",
            GroupingIdentifier=loop,
            WFControlFlowMode=0,
            WFRepeatCount=TURNS,
        ),
        action(
            "recordaudio",
            UUID=rec,
            WFRecordingStart="Immediately",
            WFRecordingCompression="Normal",
        ),
        action(
            "downloadurl",
            UUID=post,
            WFURL=text(var("PortalURL"), "/api/voice"),
            WFHTTPMethod="POST",
            WFHTTPBodyType="Form",
            ShowHeaders=True,
            WFHTTPHeaders=fields(field("Authorization", text("Bearer ", var("Token")))),
            WFFormValues=fields(
                file_field("audio", out(rec, "Recorded Audio")),
                field("session_id", text(var("SessionID"))),
                field("tts", text(tts_flag)),
            ),
        ),
        action(
            "getvalueforkey",
            UUID=sess,
            WFDictionaryKey="session_id",
            WFInput=attachment(out(post, "Contents of URL")),
        ),
        action(
            "setvariable",
            WFVariableName="SessionID",
            WFInput=attachment(out(sess, "Dictionary Value")),
        ),
        action(
            "getvalueforkey",
            UUID=reply,
            WFDictionaryKey="reply",
            WFInput=attachment(out(post, "Contents of URL")),
        ),
    ]
    if speak_with == "portal":
        actions += [
            action(
                "getvalueforkey",
                UUID=audio_url,
                WFDictionaryKey="audio_url",
                WFInput=attachment(out(post, "Contents of URL")),
            ),
            action(
                "downloadurl",
                UUID=audio,
                WFURL=text(var("PortalURL"), out(audio_url, "Dictionary Value")),
                WFHTTPMethod="GET",
            ),
            action("playsound", WFInput=attachment(out(audio, "Contents of URL"))),
        ]
    else:
        actions.append(action("speaktext", WFText=text(out(reply, "Dictionary Value"))))
    actions.append(action("repeat.count", GroupingIdentifier=loop, WFControlFlowMode=2))

    return {
        "WFWorkflowName": NAME,
        "WFWorkflowClientVersion": "2605.0.5",
        "WFWorkflowMinimumClientVersion": 900,
        "WFWorkflowMinimumClientVersionString": "900",
        "WFWorkflowIcon": {
            "WFWorkflowIconStartColor": 463140863,
            "WFWorkflowIconGlyphNumber": 59511,
        },
        "WFWorkflowTypes": [],
        "WFWorkflowInputContentItemClasses": [],
        "WFWorkflowHasShortcutInputVariables": False,
        "WFWorkflowImportQuestions": [
            {
                "ActionIndex": 0,
                "Category": "Parameter",
                "ParameterKey": "WFTextActionText",
                "DefaultValue": "https://",
                "Text": "Hermes portal URL (your tunnel, e.g. https://hermes.example.com)",
            },
            {
                "ActionIndex": 2,
                "Category": "Parameter",
                "ParameterKey": "WFTextActionText",
                "DefaultValue": "",
                "Text": "Portal token (from POST /auth/login)",
            },
        ],
        "WFWorkflowActions": actions,
    }


def main() -> int:
    p = argparse.ArgumentParser()
    p.add_argument("--unsigned", action="store_true")
    p.add_argument("--speak-with", choices=["device", "portal"], default="device")
    args = p.parse_args()
    unsigned = HERE / f"{NAME}.unsigned.shortcut"
    unsigned.write_bytes(plistlib.dumps(build(args.speak_with), fmt=plistlib.FMT_BINARY))
    print(f"wrote {unsigned}")
    if args.unsigned:
        return 0
    signed = HERE / f"{NAME}.shortcut"
    proc = subprocess.run(
        [
            "shortcuts",
            "sign",
            "--mode",
            "anyone",
            "--input",
            str(unsigned),
            "--output",
            str(signed),
        ],
        capture_output=True,
        check=False,
        text=True,
    )
    if proc.returncode != 0 or not signed.exists():
        print(f"shortcuts sign failed ({proc.returncode}): {proc.stderr.strip()}", file=sys.stderr)
        return 1
    unsigned.unlink()
    print(f"signed {signed} ({signed.stat().st_size} bytes)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
