# RC Sailboat Telemetry \& Autopilot — Prompt History

This document contains all 17 of your prompts from this session in chronological order (excluding the initial uploaded reference documents).

## Prompt 1

I have three rc-sailboat projects: One for a combind windspeed/wind direction sensor (document attached), the second for a boatspeed sensor (document attached), and the third for a combined heel/rock sensor (document attached). In addition to those projects I have a FRSKY S.port GPS that provides possiton/speed/magnetic heading. I want all of those to be conneced to one and the same ESP32 preferably Risc-v. Moreover I want the ESP32 to connect to the S.port of the tranceiver, and the sevo output for the rudder and the sheet to be input to the ESP and have two ESP outputs for these servos (I want to manipulate those servo channels in the ESP), and finally I want an input for S.bus into the ESP so I can receive additional channels. What would the best ESP for that?

\---

## Prompt 2

Lets start with a complete wireing diagram

\---

## Prompt 3

Lets start with the firmware and lets go with an incremental approach. In general I want the telemetry data to be provided through the s.port, at the same time as it is provided by a webserver on the ESP through wifi in AP-mode. Lets start with the mode where we dont intercept with the rudder and sheet servos but instead they go straight through from the servo input to the servo output.

\---

## Prompt 4

I have one channel on my radio which is maped to a three-position switch - lets call that switch "rudder-mode": In the bottom possition (lets call it "Manual") I want the rudder to be straight through (from input to output), in the middle possition (lets call it "Heading") I want the rudder input from the receiver to set the magnetic heading (moving the joystick to the left changes the heading couter clockwise, and moving it to the right changes the heading clockwise, while keeping the yoystick in the middle keeps the heading constant), in the top position (lets call it "Auto") the boat will enter an atonomous mode which we will come to later. These modes should also be settable in the through the web sever with a three possition button. In the heading mode the rudder movements must pass a PID filter whwere the P-, II, and D constants shall be possible to set in the web server graphical interface, under a settings menu.

\---

## Prompt 5

I have a nother 3 way switch in my receiver (Lets call it Waypoint-selector). Depending on the position you will select on out of three waypoint (Waypoint-1 when the selector is set all the way down, Waypoint-2 when it is set to the middle, and Way-point-3 when it is set at the top). Each waypoint represents a geograpical possition for which the sailboat is targeting. The way-points can be set in three ways:

1. By activating a spring-loaded switch on the transmitter (Lets call it Waypoint-reccord) the waypoint as selected by the Waypoint selector is set to the current position as given by the GPS.
2. By pushing one of three  buttons on the webserver GUI, the waypoint is set to the current possition as given by the GPS. (One web button per way-point)
3. By entering the coordinates in the web server GUI (one coordinate per way-point).
When the rudder mode is either "Manual" or "Heading" a virtual sensor shall give the speed towards the way-point (not speed over groun or through water), lets call it "Speed to Waypoint". This vertual sensor shoul be exposed through the S.port and the web server GUI.

\---

## Prompt 6

I have a two-way switch on my transmitter, lets call it "Training", when the Training switch is at its upper possition, or a Training button in the Web server UI is switched, combined with that the Rudder mode is set to "Auto" UI the training of the polar diagram will start.  A polar diagram is a diagram that indicates how fast the boat goes given the heading against the wind, given a certain wind-speed. The polar diagram we are aiming for here is a diagram with 5 degrees resolution and 1 m/s resolution. When entering training mode the boat should stear to the nearest 5 degree increment of the bearing towards the wind, having the wind on the port side (minimum 15 degrees towards the wind, we assume the boat cannot go higher in the wind) sailing with the same rudder algorithm as for Heading Rudder-mode ecept that it is not stearing towards a boat bearing but rather towards the bearing towards the wind, tune in the sheet servo position for the fastest 10 second average boat speed, and sail 0.1-10 cable length as given in the settings tab of the web GUI interface. After have sailed the given length it should note the fastest 10 second average boat speed and the corresponding sheet servo seting for the bearing towards the wind it was sailing, then it should tack or Gybe (whchever is the fastest and sail 180 degree contra course for the same length as previously, note fastest 10 seconds average speed, the 10 second average wind when the maximum speed was recorded, then tack or Gybe (which ever fastest) and increase the bearing towards wind with 5 degrees, sail away note max speed, wind and sheet servo settings, etc, etc until a full round (360 degrees have been acomplished). The traing should immediately be stoped when the "Trainig" switch on the transmitter or the Web GUI is inactivated, and sould go back to the mode set by Rudder-mode, the training should go on for ever until it is stopped throug the training switch.
Just a note, to make it crystal clear the polar diagram is essentially a 3 dimentional array: A vector of 360/5 wind-bearings, each containing another 10 possition vector of wind speeds (0-10 m/s), each containing a 2 possition vector containing boat speed, and sheet servo settings.
The polar diagram should be persistantly stored. There should be a button in the Web GUI under the setting tab to reset the polar diagram. When starting training the polar diagram should not be reset, but the data points recorded during the training should be overwritten.

\---

## Prompt 7

Can I snapshot the context?

\---

## Prompt 8

Lets continue.
If the Rudder-mode switch is switched to Auto, and the Training switch is inactive, the boat should stear towards the active waypoint using the fastest (not necessarilly the shortest) path. It should use the polar diagram to find the fastest tack or Gybe pattern always consulting the polar diagram, and it should automattically tack or Gybe when it is time to do so or you have reached the final layline. In case the entire polar diagram is not filled in an estimation from points around (+/-15 degrees, +/- 3 m/s) should be used, if no such points exists, keep the current heading towars wind and indicate the loss of polardiagram tracking as a virtual sensor through the S.Port and give a warning in the WEB GUI. If there are obstacles in the path, moving the rudder joystick from the center should engage temporary manual steering, if temporary manual steering causes the wind angle to be equal or less than 0 degrees into the bow when the joystick is released an automatic tack should occur and the boat should continue automatic stearing using the polar diagram for fastest way to waypoint, if the boat is instead sailing downwind moving the  joystick should engage temporary manual steering if temporary manual steering causes the wind angle to be equal or less than 0 degrees into the stern when the joystick is released an automatic Gybe should occur and the boat should continue automatic stearing using the polar diagram for fastest way to waypoint. No matter what the Rudder-mode is, distance to Layline should be exposed as a virtual sensor to the S.Port telemetry interface and exposed to the Web GUI.

\---

## 

