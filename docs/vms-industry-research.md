# VMS industry research

Research date: 2026-12-05. Scope: public documentation, operator workflows, release
notes and reported usability problems. This is a capability comparison, not a
claim of license/edition parity or a certification of this application.

## Sources and actionable findings

| Platform | Public primary source | Workflow studied | Decision for this project |
| --- | --- | --- | --- |
| Milestone XProtect | [Bookmarks, locks and restrictions](https://doc.milestonesys.com/xprotect/xprotect-smart-client/2026r1/en/bookmarks%2C-evidence-locks%2C-and-video-restrictions), [investigation](https://doc.milestonesys.com/xprotect/xprotect-smart-client/2026r1/en/investigation-and-documentation-of-incidents.html) | Mark an incident, attach notes, revisit footage, protect it separately, export for review. | Reconnect existing bookmarks; explicitly distinguish a bookmark from a retention lock. |
| Genetec Security Center | [Security Desk bookmarks](https://techdocs.genetec.com/r/en-US/Security-Desk-Getting-Started-Guide-5.13/Adding-bookmarks-to-video-sequences) | Annotate a video time, locate the annotation and review the associated recording. | Use titled point/range bookmarks and jump to the correct segment, not just the first file. |
| AXIS Camera Station Pro | [Operator manual](https://help.axis.com/en-us/axis-camera-station-pro), [feature guide](https://help.axis.com/en-us/axis-camera-station-pro-feature-guide) | Timeline investigation, snapshots, bookmark notes, evidence locking, exports and signature verification. | Add a modest original-file SHA-256 report; do not label ordinary hashes as camera signatures or proof of authenticity. |
| HikCentral Professional | [Official Control Client manual](https://enpinfo.hikvision.com/hkwsen/unzip/20260202182557_39965_doc/HikCentral%20Professional%20V3.1.0%20Control%20Client_User%20Manual_V3.1.0_20260202.pdf) | Resource organization, live/playback controls, event review and operator permissions. | Keep the established camera grid and progressive disclosure rather than copying its menu depth. |
| Avigilon Unity Video / ACC | [Client interface basics](https://docs.avigilon.com/bundle/unity-video-client-8-9/page/getting-started/interface-basics-client.htm), [navigation](https://docs.avigilon.com/bundle/unity-video-client-8-9/page/getting-started/navigate-client.htm) | Views, camera selection, recorded video and investigation tools. | Complete quick navigation and saved views without replacing existing navigation. |
| Nx Witness | [Official manual access](https://support.networkoptix.com/hc/en-us/articles/360006863413-Access-the-Nx-Witness-User-Manual), [interface](https://resources.vmsproxy.com/nx_vms_help/vms_user_interface_overview.html), [layouts](https://resources.vmsproxy.com/nx_vms_help/layout-management.html), [shortcuts](https://resources.vmsproxy.com/nx_vms_help/keyboard_shortcuts.html) | Personal views, resource navigation, investigation panels and keyboard access. | Reuse per-user saved layouts; keep keyboard navigation an optional accelerator. |
| Wisenet WAVE | [Create bookmark](https://wavevms.com/data/help/create_bookmark.html), [bookmark tab](https://www.wavevms.com/data/help/bookmarks_tab.html), [playback](https://wavevms.com/data/help/playback_in_vms.html) | Time-range bookmarks and navigation between annotations and recorded footage. | Provide an obvious bookmark entry point and honest unavailable-footage errors. |
| Bosch BVMS | [12.3 Operator Client manual](https://cdn.commerce.boschsecurity.com/public/documents/BVMS_12.3_Operation_Manual_enUS_128328001419.pdf) | Favorites/bookmarks, timeline review, native versus media exports and verification. | Identify original clips individually in checksum reports; combined/remuxed exports are different byte streams. |

## Changes, demonstrations and feedback

- [XProtect release history](https://doc.milestonesys.com/xprotect/xprotect-smart-client/2026r1/en/what-s-new-.html)
  discusses playback timing, carousel performance, snapshot context and simplified
  operator guidance. These reinforce reducing repeated work and avoiding effects
  that interfere with live video. No copied player, asset or proprietary code.
- Genetec's bookmark guide includes an operator demonstration; AXIS/Nx manuals
  contain interface examples. Public documentation was used to understand workflows,
  not to reverse-engineer restricted implementations.
- Public operator feedback surfaced during research, including
  [WAVE/Viewer usability discussion](https://www.reddit.com/r/videosurveillance/comments/17zwvy1/hanwha_wisenet_viewer_vs_wave/).
  Individual comments are anecdotal, not representative measurements. They are not
  used to assert technical product capabilities or a performance advantage.
- Recurring investigation friction addressed here: hidden annotations, repeated
  camera selection, jumping into the wrong clip, confusing bookmark/lock semantics,
  and uncertainty about what an exported checksum actually covers.

## Non-negotiable boundaries

Keep approved branding and the Live View grid. No facial recognition, biometric
identification or sensitive profiling. Do not promise ONVIF/PTZ, signed camera
video, synchronized playback, failover or 100-camera qualification without their
actual device/infrastructure and load tests. See the detailed gap matrix and
existing production-readiness gates.
