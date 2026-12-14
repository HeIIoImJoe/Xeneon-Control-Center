#include "SkinCreatorLibrary.h"
#include "Modules/ModuleManager.h"
#include "Misc/CommandLine.h"
#include "Misc/Parse.h"
#include "Misc/FileHelper.h"
#include "Containers/Ticker.h"
#include "Engine/Engine.h"
#include "Engine/GameViewportClient.h"
#include "Engine/World.h"
#include "Engine/SceneCapture2D.h"
#include "Components/SceneCaptureComponent2D.h"
#include "Engine/TextureRenderTarget2D.h"
#include "ImageUtils.h"
#include "TextureResource.h"
#include "EngineUtils.h"
static UKeyEventReceiver* PreviewReceiver=nullptr;
static FVector2D PreviewPosition=FVector2D::ZeroVector;
static bool PreviewReceiverAvailable=true;
UKeyEventReceiver* USkinCreatorLibrary::GetKeyEventReceiver(){if(!PreviewReceiverAvailable)return nullptr;if(!PreviewReceiver){PreviewReceiver=NewObject<UKeyEventReceiver>();PreviewReceiver->AddToRoot();}return PreviewReceiver;}
void USkinCreatorLibrary::SetKeyEventReceiver(UKeyEventReceiver* Receiver){if(PreviewReceiver==Receiver)return;if(PreviewReceiver)PreviewReceiver->RemoveFromRoot();PreviewReceiver=Receiver;if(PreviewReceiver)PreviewReceiver->AddToRoot();}
FVector2D USkinCreatorLibrary::GetPositionByKeyIndex(uint8 KeyIndex){return PreviewPosition;}
void USkinCreatorLibrary::SetPreviewPositionForTests(FVector2D Position){PreviewPosition=Position;}
void USkinCreatorLibrary::SetPreviewReceiverAvailableForTests(bool Available){PreviewReceiverAvailable=Available;}

// Xeneon Control Center: a desktop key simulator, for testing a generated skin on the PC. This stub never ships in a skin
// (the keyboard supplies the real SkinApi), and it does nothing unless the game is started with -SkinSimKeys=<script>.
// Script lines: "<seconds> <HCode> down|up <x> <y>" (screen pixels on the 1920 x 550 canvas), and "end <seconds>".
// With -SkinSimShots=<folder> every frame is saved as a numbered PNG; run with -benchmark -fps=30 for a fixed time step.
class FSkinApiModule:public IModuleInterface
{
 struct FStep{float Time;uint8 Code;bool Down;FVector2D At;};
 TArray<FStep> Steps;int32 Next=0;float Clock=-1.f,Until=20.f,Warm=0.f;int32 Frame=0;FString Shots,TracePath,Trace;FDelegateHandle Handle;UTextureRenderTarget2D* Target=nullptr;ASceneCapture2D* Camera=nullptr;
 virtual void StartupModule() override
 {
  FString File;if(!FParse::Value(FCommandLine::Get(),TEXT("SkinSimKeys="),File))return;
  TArray<FString> Lines;if(!FFileHelper::LoadFileToStringArray(Lines,*File))return;
  for(const FString& Line:Lines)
  {
   TArray<FString> P;Line.TrimStartAndEnd().ParseIntoArrayWS(P);if(!P.Num()||P[0].StartsWith(TEXT("#")))continue;
   if(P[0]==TEXT("end")&&P.Num()>1){Until=FCString::Atof(*P[1]);continue;}
   if(P.Num()<5)continue;FStep S;S.Time=FCString::Atof(*P[0]);S.Code=uint8(FCString::Atoi(*P[1]));S.Down=P[2]==TEXT("down");S.At=FVector2D(FCString::Atof(*P[3]),FCString::Atof(*P[4]));Steps.Add(S);
  }
  Steps.Sort([](const FStep& A,const FStep& B){return A.Time<B.Time;});
  FParse::Value(FCommandLine::Get(),TEXT("SkinSimShots="),Shots);FParse::Value(FCommandLine::Get(),TEXT("SkinSimTrace="),TracePath);
  Handle=FTicker::GetCoreTicker().AddTicker(FTickerDelegate::CreateRaw(this,&FSkinApiModule::Tick));
 }
 // The same top-down orthographic capture as the builder's preview (post-processing off), once per frame.
 void Save(UWorld* World)
 {
  if(!World)return;
  if(!Target){Target=NewObject<UTextureRenderTarget2D>(GetTransientPackage());Target->AddToRoot();Target->InitCustomFormat(1920,550,PF_FloatRGBA,true);Target->UpdateResourceImmediate(true);}
  if(!Camera){Camera=World->SpawnActor<ASceneCapture2D>(FVector(0,0,1500),FRotator(-90,-90,0));if(!Camera)return;auto* C=Camera->GetCaptureComponent2D();C->ProjectionType=ECameraProjectionMode::Orthographic;C->OrthoWidth=1920;C->TextureTarget=Target;C->CaptureSource=SCS_SceneColorHDR;C->bCaptureEveryFrame=false;C->bCaptureOnMovement=false;C->ShowFlags.SetPostProcessing(false);}
  Camera->GetCaptureComponent2D()->CaptureScene();
  FReadSurfaceDataFlags Flags(RCM_UNorm);Flags.SetLinearToGamma(true);TArray<FColor> Pixels;
  if(!Target->GameThread_GetRenderTargetResource()->ReadPixels(Pixels,Flags)||Pixels.Num()!=1920*550)return;
  for(FColor& P:Pixels)P.A=255;TArray<uint8> Png;FImageUtils::CompressImageArray(1920,550,Pixels,Png);FFileHelper::SaveArrayToFile(Png,*FString::Printf(TEXT("%s/f%05d.png"),*Shots,Frame++));
 }
 virtual void ShutdownModule() override{if(Handle.IsValid())FTicker::GetCoreTicker().RemoveTicker(Handle);}
 bool Tick(float Delta)
 {
  if(!GEngine||!GEngine->GameViewport||!GEngine->GameViewport->Viewport)return true;
  // Let the level start and the layers bind to the receiver before the clock runs.
  if(Warm<1.f){Warm+=Delta;return true;}
  Clock=Clock<0?0:Clock+Delta;
  if(UKeyEventReceiver* Receiver=USkinCreatorLibrary::GetKeyEventReceiver())
   while(Next<Steps.Num()&&Steps[Next].Time<=Clock){const FStep& S=Steps[Next++];PreviewPosition=S.At;Receiver->OnKeyEvent.Broadcast(S.Code,S.Down,S.Down?100:0);}
  if(!Shots.IsEmpty())Save(GEngine->GameViewport->GetWorld());
  // -SkinSimTrace=<csv>: every layer actor's place, heading and scale on every frame.
  if(!TracePath.IsEmpty())if(UWorld* World=GEngine->GameViewport->GetWorld())for(TActorIterator<AActor> It(World);It;++It){const FString Name=It->GetClass()->GetName();if(!Name.StartsWith(TEXT("BP_Layer")))continue;const FVector L=It->GetActorLocation(),S=It->GetActorScale3D();Trace+=FString::Printf(TEXT("%.3f,%s,%.1f,%.1f,%.1f,%.3f,%.3f\n"),Clock,*Name,L.X,L.Y,It->GetActorRotation().Yaw,S.X,S.Y);}
  if(Clock>Until){if(!TracePath.IsEmpty())FFileHelper::SaveStringToFile(Trace,*TracePath);FPlatformMisc::RequestExit(false);return false;}
  return true;
 }
};
IMPLEMENT_MODULE(FSkinApiModule,SkinApi)
